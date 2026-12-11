import { lstat, open } from 'node:fs/promises'
import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { isAbsentFsError } from './git-checkpoint-attributes-guard'
import {
  buildCheckpointEnv,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

export const MAX_LFS_POINTER_BYTES = 1024
export const MAX_LFS_POINTER_SCAN_BYTES = 4096
const CAT_FILE_BATCH_CHECK_CHUNK_SIZE = 2000
const CAT_FILE_BATCH_CONTENT_CHUNK_SIZE = 500
const MAX_INT64 = 9_223_372_036_854_775_807n

const GIT_OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const BATCH_CHECK_LINE_RE = /^(blob|tree|commit|tag) (\d+) ((?:[0-9a-f]{40}|[0-9a-f]{64}))$/
const BATCH_HEADER_RE = /^((?:[0-9a-f]{40}|[0-9a-f]{64})) (blob|tree|commit|tag) (\d+)$/

const LFS_POINTER_VERSION_LINES = new Set([
  'version https://git-lfs.github.com/spec/v1',
  'version https://hawser.github.com/spec/v1',
  'version http://git-media.io/v/2'
])
const LFS_POINTER_OID_VALUE_RE = /^sha256:[0-9a-f]{64}$/
const LFS_POINTER_SIZE_VALUE_RE = /^[+-]?\d+$/
const LFS_POINTER_EXT_KEY_RE = /^ext-\d-\S+$/
const ASCII_EDGE_WHITESPACE_RE = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g

export function classifyCheckpointEntryMode(mode: string): 'regular' | 'skip' {
  if (mode === '120000' || mode === '160000') {
    return 'skip'
  }
  if (/^100[0-7]{3}$/.test(mode)) {
    return 'regular'
  }
  throw new Error(`Unexpected checkpoint tree entry mode "${mode}".`)
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

/** Detect whether `bytes` decodes as a Git LFS pointer matching git-lfs's `lfs/pointer.go` decoder. */
export function isGitLfsPointer(bytes: Buffer): boolean {
  if (bytes.length === 0 || bytes.length > MAX_LFS_POINTER_SCAN_BYTES || bytes.includes(0)) {
    return false
  }
  const text = bytes.toString('utf8')
  if (Buffer.compare(Buffer.from(text, 'utf8'), bytes) !== 0) {
    return false
  }
  const trimmed = text.replace(ASCII_EDGE_WHITESPACE_RE, '')
  if (trimmed.length === 0 || Buffer.byteLength(trimmed, 'utf8') > MAX_LFS_POINTER_BYTES) {
    return false
  }
  const lines: string[] = []
  for (const raw of trimmed.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.length === 0) {
      continue
    }
    if (hasControlChar(line)) {
      return false
    }
    lines.push(line)
  }
  if (lines.length < 3 || !LFS_POINTER_VERSION_LINES.has(lines[0]!)) {
    return false
  }
  const seenKeys = new Set<string>(['version'])
  let hasOid = false
  let hasSize = false
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    const space = line.indexOf(' ')
    if (space <= 0) {
      return false
    }
    const key = line.slice(0, space)
    const value = line.slice(space + 1)
    if (!value || seenKeys.has(key) || hasSize) {
      return false
    }
    seenKeys.add(key)
    if (key === 'oid') {
      if (!LFS_POINTER_OID_VALUE_RE.test(value)) {
        return false
      }
      hasOid = true
    } else if (key === 'size') {
      if (!hasOid || !LFS_POINTER_SIZE_VALUE_RE.test(value)) {
        return false
      }
      const parsedSize = BigInt(value)
      if (parsedSize < 0n || parsedSize > MAX_INT64) {
        return false
      }
      hasSize = true
    } else if (LFS_POINTER_EXT_KEY_RE.test(key)) {
      if (!LFS_POINTER_OID_VALUE_RE.test(value)) {
        return false
      }
    } else {
      return false
    }
  }
  return hasOid && hasSize
}

/** Parse binary `git cat-file --batch` stdout by exact byte offsets and collect OIDs of LFS pointer blobs. */
export function parseCatFileBatchPointers(
  stdout: Buffer,
  expectedOids: readonly string[],
  pointerOids: Set<string>
): void {
  let offset = 0
  for (let i = 0; i < expectedOids.length; i++) {
    const expectedOid = expectedOids[i]!
    if (offset >= stdout.length) {
      throw new Error(
        `Truncated git cat-file --batch output before checkpoint blob "${expectedOid}".`
      )
    }
    const headerEnd = stdout.indexOf(0x0a, offset)
    if (headerEnd === -1) {
      throw new Error(`Malformed git cat-file --batch header for checkpoint blob "${expectedOid}".`)
    }
    const header = stdout.subarray(offset, headerEnd).toString('utf8')
    const match = BATCH_HEADER_RE.exec(header)
    if (!match || match[1] !== expectedOid || match[2] !== 'blob') {
      throw new Error(
        `Unexpected git cat-file --batch header for checkpoint blob "${expectedOid}": ${header}`
      )
    }
    const size = Number(match[3]!)
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_LFS_POINTER_SCAN_BYTES) {
      throw new Error(
        `Unexpected git cat-file --batch size for checkpoint blob "${expectedOid}": ${match[3]}`
      )
    }
    const bodyStart = headerEnd + 1
    const bodyEnd = bodyStart + size
    if (bodyEnd >= stdout.length || stdout[bodyEnd] !== 0x0a) {
      throw new Error(
        `Truncated or unterminated git cat-file --batch body for checkpoint blob "${expectedOid}".`
      )
    }
    if (isGitLfsPointer(stdout.subarray(bodyStart, bodyEnd))) {
      pointerOids.add(expectedOid)
    }
    offset = bodyEnd + 1
  }
  if (offset !== stdout.length) {
    throw new Error(
      `Unexpected trailing bytes in git cat-file --batch output (${stdout.length - offset} bytes).`
    )
  }
}

/** Return the subset of `oids` that decode as Git LFS pointer blobs without reading large blobs. */
export async function findGitLfsPointerBlobOids(
  topTarget: CheckpointGitTarget,
  oids: readonly string[]
): Promise<Set<string>> {
  const uniqueOids: string[] = []
  const seen = new Set<string>()
  for (const oid of oids) {
    if (!GIT_OID_RE.test(oid)) {
      throw new Error(`Cannot inspect invalid checkpoint blob OID "${oid}".`)
    }
    if (!seen.has(oid)) {
      seen.add(oid)
      uniqueOids.push(oid)
    }
  }
  if (uniqueOids.length === 0) {
    return new Set()
  }

  const smallBlobOids: string[] = []
  for (let start = 0; start < uniqueOids.length; start += CAT_FILE_BATCH_CHECK_CHUNK_SIZE) {
    const chunk = uniqueOids.slice(start, start + CAT_FILE_BATCH_CHECK_CHUNK_SIZE)
    const stdin = `${chunk.join('\n')}\n`
    const result = await runCheckpointGit(
      topTarget,
      ['cat-file', '--batch-check=%(objecttype) %(objectsize) %(objectname)'],
      {
        stdin,
        maxBuffer: Math.max(chunk.length * 128 + 64 * 1024, 1024 * 1024)
      }
    )
    const lines = result.stdout.split(/\r?\n/)
    if (lines.at(-1) === '') {
      lines.pop()
    }
    if (lines.length !== chunk.length) {
      throw new Error(
        `Incomplete git cat-file --batch-check output: expected ${chunk.length} objects, got ${lines.length}.`
      )
    }
    for (let i = 0; i < chunk.length; i++) {
      const expectedOid = chunk[i]!
      const line = lines[i]!
      const match = BATCH_CHECK_LINE_RE.exec(line)
      if (!match || match[3] !== expectedOid) {
        throw new Error(
          `Could not inspect checkpoint object "${expectedOid}" during restore: ${line}`
        )
      }
      const type = match[1]!
      const size = Number(match[2]!)
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error(`Invalid object size for checkpoint object "${expectedOid}": ${match[2]}`)
      }
      if (type === 'blob' && size > 0 && size <= MAX_LFS_POINTER_SCAN_BYTES) {
        smallBlobOids.push(expectedOid)
      }
    }
  }
  if (smallBlobOids.length === 0) {
    return new Set()
  }

  const wslDistro = checkpointWslDistro(topTarget.cwd, topTarget.wslDistro)
  const pointerOids = new Set<string>()
  for (let start = 0; start < smallBlobOids.length; start += CAT_FILE_BATCH_CONTENT_CHUNK_SIZE) {
    const chunk = smallBlobOids.slice(start, start + CAT_FILE_BATCH_CONTENT_CHUNK_SIZE)
    const stdin = `${chunk.join('\n')}\n`
    const { stdout } = await gitExecFileAsyncBuffer(['cat-file', '--batch'], {
      cwd: topTarget.cwd,
      ...(wslDistro ? { wslDistro } : {}),
      ...(topTarget.signal ? { signal: topTarget.signal } : {}),
      ...(topTarget.timeoutMs !== undefined ? { timeout: topTarget.timeoutMs } : {}),
      env: buildCheckpointEnv(),
      stdin,
      maxBuffer: chunk.length * (MAX_LFS_POINTER_SCAN_BYTES + 128) + 64 * 1024,
      admissionTier: 'interactive'
    })
    parseCatFileBatchPointers(stdout, chunk, pointerOids)
  }
  return pointerOids
}

/** True when the worktree path is absent or already holds pointer text, so writing a pointer blob there loses no payload. */
export async function worktreeHoldsNoLfsPayload(
  topLevel: string,
  relPath: string,
  wslDistro: string | undefined
): Promise<boolean> {
  const resolved = resolveContainedHostTarget(topLevel, relPath, wslDistro)
  if (!resolved) {
    return false
  }
  try {
    const info = await lstat(resolved.hostPath)
    if (!info.isFile() || info.size === 0 || info.size > MAX_LFS_POINTER_SCAN_BYTES) {
      return false
    }
    const handle = await open(resolved.hostPath, 'r')
    try {
      const buffer = Buffer.alloc(MAX_LFS_POINTER_SCAN_BYTES + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return isGitLfsPointer(buffer.subarray(0, bytesRead))
    } finally {
      await handle.close()
    }
  } catch (error) {
    return isAbsentFsError(error)
  }
}
