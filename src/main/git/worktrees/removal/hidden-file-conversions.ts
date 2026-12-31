import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { iterateNulDelimitedFields } from '#shared/git/commands/nul-delimited-fields'
import { openLocalRegularFile } from '../../../filesystem/local-file-io/local-regular-file-read'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'

const CHUNK_BYTES = 256 * 1024
// The output cap applies before stripping WSL login banners and fences.
const CAPTURE_HEADROOM = 64 * 1024
export type HiddenFile = { path: string; mode: string; oid: string; size: number }
type Candidate = HiddenFile & { raw: string }

async function hashFiles(files: HiddenFile[], execution: GitExecOptions, overrides?: string[]) {
  const args = overrides ? [...overrides, 'hash-object'] : ['hash-object', '--no-filters']
  const { stdout } = await gitExecFileAsync([...args, '--stdin-paths'], {
    ...execution,
    stdin: `${files.map(({ path }) => path).join('\n')}\n`
  })
  const hashes = stdout.trim().split(/\r?\n/)
  if (hashes.length !== files.length) {
    throw new Error('Incomplete hidden file comparison')
  }
  return hashes
}

export async function compareHiddenFiles(
  files: HiddenFile[],
  execution: GitExecOptions
): Promise<string[]> {
  // check-attr repeats each path three times. Leave room for names and values under Git's output cap.
  const changed: string[] = []
  let end = 0
  while (end < files.length) {
    const start = end
    let bytes = 0
    do {
      bytes += Buffer.byteLength(files[end++].path) + 64
    } while (end < files.length && bytes < 2 * 1024 * 1024)
    changed.push(...(await compareHiddenBatch(files.slice(start, end), execution)))
  }
  return changed
}

async function compareHiddenBatch(
  files: HiddenFile[],
  execution: GitExecOptions
): Promise<string[]> {
  // A raw match needs no conversion. With core.symlinks=false, link text is always stored raw.
  const raw = await hashFiles(files, execution)
  const candidates: Candidate[] = []
  const changed: string[] = []
  for (const [index, file] of files.entries()) {
    if (file.oid !== raw[index]) {
      if (file.mode === '120000') {
        changed.push(file.path)
      } else {
        candidates.push({ ...file, raw: raw[index] })
      }
    }
  }
  if (!candidates.length) {
    return changed
  }
  const { overrides, conversions } = await checkoutConversions(candidates, execution)
  const normalized = await hashFiles(candidates, execution, overrides)
  const verify: Candidate[] = []
  for (const [index, file] of candidates.entries()) {
    const conversion = conversions.get(file)
    if (file.oid !== normalized[index]) {
      changed.push(file.path)
    } else if (
      conversion === 'encoding' ||
      (conversion === 'ident' && (await hasIdentExpansion(file, execution)))
    ) {
      verify.push(file)
    }
  }
  if (verify.length) {
    changed.push(...(await verifyCheckout(verify, overrides, execution)))
  }
  return changed
}

// A clean filter can discard the only copy of a local edit. An LFS pointer alone cannot restore its payload.
async function checkoutConversions(files: Candidate[], execution: GitExecOptions) {
  const { stdout } = await gitExecFileAsync(
    ['check-attr', '-z', '--stdin', 'filter', 'ident', 'working-tree-encoding'],
    { ...execution, stdin: `${files.map(({ path }) => path).join('\0')}\0` }
  )
  const fields = iterateNulDelimitedFields(stdout)
  const value = (path: string, name: string): string => {
    if (fields.next().value !== path || fields.next().value !== name) {
      throw new Error('Incomplete hidden file attributes')
    }
    const field = fields.next()
    if (field.done) {
      throw new Error('Incomplete hidden file attributes')
    }
    return field.value
  }
  const conversions = new Map<Candidate, 'encoding' | 'ident'>()
  const overrides: string[] = []
  const drivers = new Set<string>()
  let remaining = 8192
  for (const file of files) {
    const driver = value(file.path, 'filter')
    const ident = value(file.path, 'ident')
    const encoding = value(file.path, 'working-tree-encoding')
    if (encoding !== 'unspecified' && encoding !== 'unset') {
      conversions.set(file, 'encoding')
    } else if (ident === 'set') {
      conversions.set(file, 'ident')
    }
    if (drivers.has(driver)) {
      continue
    }
    if (/[=\p{Cc}\uFFFD]/u.test(driver)) {
      throw new Error('Cannot override a selected filter during removal')
    }
    // An explicit filter= selects the empty driver. Bound the command line on Windows.
    drivers.add(driver)
    for (const setting of ['process=', 'clean=', 'smudge=', 'required=false']) {
      const key = `filter.${driver}.${setting}`
      remaining -= key.length + 4
      if (remaining < 0) {
        throw new Error('Cannot override a selected filter during removal')
      }
      overrides.push('-c', key)
    }
  }
  if (fields.next().value !== '' || !fields.next().done) {
    throw new Error('Incomplete hidden file attributes')
  }
  return { overrides, conversions }
}

// A freshly staged CRLF file can still have a literal $Id$ until its first checkout.
async function hasIdentExpansion(
  file: Candidate,
  { cwd, signal }: GitExecOptions
): Promise<boolean> {
  signal?.throwIfAborted()
  const { handle, stats } = await openLocalRegularFile(join(cwd, file.path))
  try {
    if (stats.size !== file.size) {
      throw new Error('Hidden file changed during removal')
    }
    const stream = handle.createReadStream({
      autoClose: false,
      signal,
      end: file.size,
      highWaterMark: CHUNK_BYTES
    })
    const hash = blobHash(file)
    let expanded = false
    let tail = ''
    for await (const chunk of stream) {
      hash.update(chunk)
      if (!expanded) {
        const text = tail + chunk.toString('latin1')
        expanded = text.includes('$Id:')
        tail = text.slice(-3)
      }
    }
    if (hash.digest('hex') !== file.raw) {
      throw new Error('Hidden file changed during removal')
    }
    return expanded
  } finally {
    await handle.close()
  }
}

export function blobHash({ oid, size }: Pick<HiddenFile, 'oid' | 'size'>) {
  return createHash(oid.length === 64 ? 'sha256' : 'sha1').update(`blob ${size}\0`)
}

// Git can collapse edited $Id: ... $ text. Check that checkout restores the exact bytes.
async function verifyCheckout(
  files: Candidate[],
  overrides: string[],
  execution: GitExecOptions
): Promise<string[]> {
  const args = ['--no-replace-objects', ...overrides, 'cat-file', '--filters']
  const options = { ...execution, env: offlineGitEnv() }
  let hashed = 0
  const matches = async (file: Candidate, bytes: Buffer): Promise<boolean> => {
    const hash = blobHash(file)
    for (let pos = 0; pos < bytes.length; pos += CHUNK_BYTES) {
      if (hashed >= CHUNK_BYTES) {
        await setImmediate(undefined, { signal: execution.signal })
        hashed = 0
      }
      const chunk = bytes.subarray(pos, pos + CHUNK_BYTES)
      hash.update(chunk)
      hashed += chunk.length
    }
    return bytes.length === file.size && hash.digest('hex') === file.raw
  }
  // --batch strips leading whitespace. Prefixing ./ changes nested attribute matching.
  const literal = files.filter(({ path }) => /^[ \t]/.test(path))
  if (literal.length > 4) {
    throw new Error('Cannot verify hidden files within removal limits')
  }
  for (const file of literal) {
    const { stdout } = await gitExecFileAsyncBuffer([...args, `--path=${file.path}`, file.oid], {
      ...options,
      maxBuffer: file.size + CAPTURE_HEADROOM
    })
    if (!(await matches(file, stdout))) {
      return [file.path]
    }
  }
  const batch = files.filter(({ path }) => !/^[ \t]/.test(path))
  if (!batch.length) {
    return []
  }
  const { stdout } = await gitExecFileAsyncBuffer([...args, '--batch=%(objectname)'], {
    ...options,
    maxBuffer: batch.reduce(
      (limit, file) => limit + file.size + file.oid.length + 2,
      CAPTURE_HEADROOM
    ),
    stdin: batch.map(({ path, oid }) => `${oid} ${path}\n`).join('')
  })
  // Git reports the stored length. Frame the converted bytes by the observed file size.
  let at = 0
  for (const file of batch) {
    const from = at + file.oid.length + 1
    const end = from + file.size
    if (
      stdout.toString('utf8', at, from) !== `${file.oid}\n` ||
      stdout[end] !== 10 ||
      !(await matches(file, stdout.subarray(from, end)))
    ) {
      return [file.path]
    }
    at = end + 1
  }
  if (at !== stdout.length) {
    throw new Error('Incomplete checkout comparison')
  }
  return []
}
