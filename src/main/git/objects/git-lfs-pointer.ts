const MAX_LFS_POINTER_BYTES = 1024
export const MAX_LFS_POINTER_SCAN_BYTES = 4096
const MAX_INT64 = 9_223_372_036_854_775_807n

const LFS_POINTER_VERSION_LINES = new Set([
  'version https://git-lfs.github.com/spec/v1',
  'version https://hawser.github.com/spec/v1',
  'version http://git-media.io/v/2'
])
const LFS_POINTER_OID_VALUE_RE = /^sha256:[0-9a-f]{64}$/
const LFS_POINTER_SIZE_VALUE_RE = /^[+-]?\d+$/
const LFS_POINTER_EXT_KEY_RE = /^ext-\d-\S+$/
const ASCII_EDGE_WHITESPACE_RE = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

export type GitLfsPointer = { oid: string; size: bigint; hasExtensions: boolean }

/** Decode a Git LFS pointer matching git-lfs's `lfs/pointer.go` decoder. */
export function parseGitLfsPointer(bytes: Buffer): GitLfsPointer | null {
  if (bytes.length === 0 || bytes.length > MAX_LFS_POINTER_SCAN_BYTES || bytes.includes(0)) {
    return null
  }
  const text = bytes.toString('utf8')
  if (Buffer.compare(Buffer.from(text, 'utf8'), bytes) !== 0) {
    return null
  }
  const trimmed = text.replace(ASCII_EDGE_WHITESPACE_RE, '')
  if (trimmed.length === 0 || Buffer.byteLength(trimmed, 'utf8') > MAX_LFS_POINTER_BYTES) {
    return null
  }
  const lines: string[] = []
  for (const raw of trimmed.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.length === 0) {
      continue
    }
    if (hasControlChar(line)) {
      return null
    }
    lines.push(line)
  }
  if (lines.length < 3 || !LFS_POINTER_VERSION_LINES.has(lines[0]!)) {
    return null
  }
  const seenKeys = new Set<string>(['version'])
  let oid: string | undefined
  let size: bigint | undefined
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    const space = line.indexOf(' ')
    if (space <= 0) {
      return null
    }
    const key = line.slice(0, space)
    const value = line.slice(space + 1)
    if (!value || seenKeys.has(key) || size !== undefined) {
      return null
    }
    seenKeys.add(key)
    if (key === 'oid') {
      if (!LFS_POINTER_OID_VALUE_RE.test(value)) {
        return null
      }
      oid = value.slice('sha256:'.length)
    } else if (key === 'size') {
      if (!oid || !LFS_POINTER_SIZE_VALUE_RE.test(value)) {
        return null
      }
      const parsedSize = BigInt(value)
      if (parsedSize < 0n || parsedSize > MAX_INT64) {
        return null
      }
      size = parsedSize
    } else if (LFS_POINTER_EXT_KEY_RE.test(key)) {
      if (!LFS_POINTER_OID_VALUE_RE.test(value)) {
        return null
      }
    } else {
      return null
    }
  }
  return oid && size !== undefined ? { oid, size, hasExtensions: seenKeys.size > 3 } : null
}
