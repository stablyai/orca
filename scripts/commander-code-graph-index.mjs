import { runProcess, spawnProcess } from '@orca/process-host'

export const maxGraphFileBytes = 128 * 1024
const maxHeaderBytes = 96
const fullOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

function catFileSpec(root, mode) {
  return {
    program: 'git',
    args: ['--no-replace-objects', 'cat-file', mode],
    cwd: root,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }
  }
}

async function catFile(root, mode, files, payloadBytes = 0) {
  const result = await runProcess({
    ...catFileSpec(root, mode),
    input: `${files.map(({ oid }) => oid).join('\n')}\n`,
    captureStdoutAsBytes: true,
    maxOutputBytes: payloadBytes + files.length * maxHeaderBytes,
    killOnOutputLimit: true,
    timeoutMs: 15_000
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error('Cannot read the Git index blobs')
  }
  return result.stdoutBytes
}

async function inspectIndexFiles(root, paths, indexed) {
  const files = []
  for (const path of paths) {
    const oid = indexed.get(path)
    if (typeof oid === 'string' && fullOid.test(oid)) {
      if (files.length === 500) {
        throw new Error('Git index batch exceeds 500 paths')
      }
      files.push({ path, oid })
    }
  }
  const inspected = new Map()
  if (!files.length) {
    return inspected
  }

  const metadata = (await catFile(root, '--batch-check', files)).toString('latin1').split('\n')
  if (metadata.pop() !== '' || metadata.length !== files.length) {
    throw new Error('Incomplete Git index metadata')
  }
  for (const [i, file] of files.entries()) {
    const header = metadata[i]
    if (header === `${file.oid} missing`) {
      continue
    }
    const match = /^(\w+) (blob|commit|tree|tag) (\d+)$/.exec(header)
    if (!match || match[1] !== file.oid) {
      throw new Error('Invalid Git index metadata')
    }
    const size = Number(match[3])
    if (match[2] === 'blob' && size <= maxGraphFileBytes) {
      inspected.set(file.path, { ...file, size })
    }
  }
  return inspected
}

// A partial response needs another chunk. A missing object is a complete response.
function parseBlob(bytes, offset, { oid, size }) {
  const end = bytes.indexOf(10, offset)
  if ((end === -1 ? bytes.length : end) - offset > maxHeaderBytes) {
    throw new Error('Invalid Git blob header')
  }
  if (end === -1) {
    return null
  }
  const header = bytes.toString('latin1', offset, end)
  if (header === `${oid} missing`) {
    return { next: end + 1 }
  }
  if (header !== `${oid} blob ${size}`) {
    throw new Error('Invalid Git blob identity or size')
  }
  const terminator = end + 1 + size
  if (bytes.length <= terminator) {
    return null
  }
  if (bytes[terminator] !== 10) {
    throw new Error('Invalid Git blob terminator')
  }
  return { next: terminator + 1, data: bytes.subarray(end + 1, terminator) }
}

export async function readIndexGraphFiles(root, paths, indexed, available) {
  const inspected = await inspectIndexFiles(root, paths, indexed)
  const blobs = new Map()
  const selected = []
  let total = 0
  for (const file of inspected.values()) {
    if (total + file.size <= available) {
      selected.push(file)
      total += file.size
    }
  }
  if (!selected.length) {
    return blobs
  }
  const bytes = await catFile(root, '--batch', selected, total)
  let offset = 0
  for (const file of selected) {
    const blob = parseBlob(bytes, offset, file)
    if (!blob) {
      throw new Error('Incomplete Git blob')
    }
    if (blob.data) {
      blobs.set(file.path, blob.data)
    }
    offset = blob.next
  }
  if (offset !== bytes.length) {
    throw new Error('Unexpected Git blob data')
  }
  return blobs
}

async function requestBlob(child, chunks, file) {
  const buffer = Buffer.allocUnsafe(maxHeaderBytes + file.size + 2)
  const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
  try {
    child.stdin.write(`${file.oid}\n`)
    let length = 0
    for (;;) {
      const { value, done } = await chunks.next()
      if (done || value.length > buffer.length - length) {
        throw new Error('Incomplete or oversized Git blob response')
      }
      length += value.copy(buffer, length)
      const blob = parseBlob(buffer.subarray(0, length), 0, file)
      if (blob) {
        if (blob.next !== length) {
          throw new Error('Unexpected Git blob data')
        }
        return blob.data
      }
    }
  } finally {
    clearTimeout(timer)
  }
}

function openBlobReader(root) {
  const child = spawnProcess({ ...catFileSpec(root, '--batch'), stdio: ['pipe', 'pipe', 'ignore'] })
  const chunks = child.stdout[Symbol.asyncIterator]()
  const closed = new Promise((resolve) => child.once('close', resolve))
  child.once('error', () => child.stdout.destroy())
  child.stdin.on('error', () => child.kill('SIGKILL'))
  return {
    read: (file) => requestBlob(child, chunks, file),
    async close() {
      child.stdin.end()
      child.kill('SIGKILL')
      await closed
    }
  }
}

export async function* readIndexGraphSources(root, paths, indexed, available) {
  // One size query and one persistent blob process, including on Git 2.25. Only request
  // the next source after the resolver has spent any bytes its package manifests need.
  const inspected = await inspectIndexFiles(root, paths, indexed)
  let reader
  try {
    for (const path of paths) {
      const remaining = available()
      if (remaining <= 0) {
        break
      }
      const file = inspected.get(path)
      if (!file || file.size > remaining) {
        yield [path, undefined]
        continue
      }
      reader ??= openBlobReader(root)
      yield [path, await reader.read(file)]
    }
  } finally {
    // The consumer can stop at the edge cap or throw while resolving a manifest.
    await reader?.close()
  }
}
