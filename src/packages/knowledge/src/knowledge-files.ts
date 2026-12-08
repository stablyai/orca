import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

type FileStamp = {
  dev: bigint
  ino: bigint
  size: bigint
  mtimeNs: bigint
  ctimeNs: bigint
  nlink: bigint
}

function stamp(value: FileStamp): string {
  return [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs, value.nlink].join(':')
}

function segmentsOf(relative: string): string[] {
  const segments = relative.split('/')
  if (
    isAbsolute(relative) ||
    /^[a-z]:/i.test(relative) ||
    /[\\\0:]/.test(relative) ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error('Unsafe knowledge path')
  }
  return segments
}

export async function checkedKnowledgePath(root: string, relative: string): Promise<string> {
  const segments = segmentsOf(relative)
  const canonicalRoot = resolve(root)
  const rootStat = await lstat(canonicalRoot, { bigint: true })
  if (!rootStat.isDirectory() || (await realpath(canonicalRoot)) !== canonicalRoot) {
    throw new Error('Knowledge root must be a real directory')
  }
  let current = canonicalRoot
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment)
    const info = await lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(current)) !== current) {
      throw new Error('Unsafe knowledge directory')
    }
  }
  return join(current, segments.at(-1)!)
}

export async function* iterateKnowledgeFile(
  root: string,
  relative: string,
  maxBytes: number,
  options: { chunkBytes?: number; expectedVersion?: string } = {}
): AsyncGenerator<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new Error('Invalid knowledge file byte limit')
  }
  const path = await checkedKnowledgePath(root, relative)
  const rootBefore = await lstat(resolve(root), { bigint: true })
  const before = await lstat(path, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n) {
    throw new Error('Knowledge files must be regular files without symbolic or hard links')
  }
  if (options.expectedVersion && options.expectedVersion !== stamp(before)) {
    throw new Error('Knowledge file changed before reading')
  }
  if (before.size > BigInt(maxBytes)) {
    throw new Error('Knowledge file exceeds its byte limit')
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || stamp(opened) !== stamp(before)) {
      throw new Error('Knowledge file changed during read')
    }
    let total = 0
    const chunkBytes = options.chunkBytes ?? 64 * 1024
    if (!Number.isInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > 64 * 1024) {
      throw new Error('Invalid Knowledge file chunk size')
    }
    const chunk = Buffer.alloc(chunkBytes)
    while (true) {
      const { bytesRead } = await handle.read(
        chunk,
        0,
        Math.min(chunk.length, maxBytes - total + 1),
        null
      )
      if (bytesRead === 0) {
        break
      }
      total += bytesRead
      if (total > maxBytes) {
        throw new Error('Knowledge file exceeds its byte limit')
      }
      yield chunk.subarray(0, bytesRead)
    }
    const after = await handle.stat({ bigint: true })
    const current = await lstat(await checkedKnowledgePath(root, relative), { bigint: true })
    const rootAfter = await lstat(resolve(root), { bigint: true })
    if (
      stamp(after) !== stamp(before) ||
      stamp(current) !== stamp(before) ||
      rootBefore.dev !== rootAfter.dev ||
      rootBefore.ino !== rootAfter.ino
    ) {
      throw new Error('Knowledge file changed during read')
    }
  } finally {
    await handle.close()
  }
}

export async function knowledgeFileVersion(root: string, relative: string): Promise<string> {
  const info = await lstat(await checkedKnowledgePath(root, relative), { bigint: true })
  if (!info.isFile() || info.nlink !== 1n) {
    throw new Error('Knowledge files must be regular files without symbolic or hard links')
  }
  return stamp(info)
}

export async function visitKnowledgeFile(
  root: string,
  relative: string,
  maxBytes: number,
  visit: (chunk: Buffer) => void | Promise<void>
): Promise<number> {
  let total = 0
  for await (const chunk of iterateKnowledgeFile(root, relative, maxBytes)) {
    await visit(chunk)
    total += chunk.length
  }
  return total
}

export async function readKnowledgeFile(
  root: string,
  relative: string,
  maxBytes: number
): Promise<Buffer> {
  const chunks: Buffer[] = []
  const total = await visitKnowledgeFile(root, relative, maxBytes, (chunk) => {
    chunks.push(Buffer.from(chunk))
  })
  return Buffer.concat(chunks, total)
}

export async function digestKnowledgeFile(
  root: string,
  relative: string
): Promise<{ hash: string; size: number }> {
  const hash = createHash('sha256')
  const size = await visitKnowledgeFile(root, relative, Number.MAX_SAFE_INTEGER, (chunk) => {
    hash.update(chunk)
  })
  return { hash: hash.digest('hex'), size }
}

export async function readKnowledgeTextWindow(
  root: string,
  relative: string,
  expectedHash: string,
  offset: number,
  maxChars: number
): Promise<{
  text: string
  offset: number
  nextOffset: number | null
  startLine: number
  endLine: number
}> {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(maxChars) ||
    maxChars < 2 ||
    maxChars > 3000
  ) {
    throw new Error('Invalid Knowledge evidence window')
  }
  const hash = createHash('sha256')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let total = 0
  let window = ''
  let startLine = 1
  const windowStart = Math.max(0, offset - 1)
  const consume = (text: string) => {
    if (text.includes('\0')) {
      throw new Error('Knowledge evidence contains binary data, not UTF-8 text')
    }
    const before = text.slice(0, Math.max(0, offset - total))
    startLine += before.split('\n').length - 1
    const start = Math.max(0, windowStart - total)
    const end = Math.min(text.length, offset + maxChars + 1 - total)
    if (end > start) {
      window += text.slice(start, end)
    }
    total += text.length
  }
  await visitKnowledgeFile(root, relative, Number.MAX_SAFE_INTEGER, (chunk) => {
    hash.update(chunk)
    consume(decoder.decode(chunk, { stream: true }))
  })
  consume(decoder.decode())
  if (hash.digest('hex') !== expectedHash) {
    throw new Error('Knowledge evidence hash mismatch')
  }
  if (offset > total) {
    throw new Error('Knowledge evidence offset is outside the retained text')
  }
  const start = offset - windowStart
  if (
    start &&
    /[\uD800-\uDBFF]/.test(window[start - 1]!) &&
    /[\uDC00-\uDFFF]/.test(window[start]!)
  ) {
    throw new Error('Knowledge evidence offset splits a Unicode character')
  }
  let end = Math.min(window.length, start + maxChars)
  if (/[\uD800-\uDBFF]/.test(window[end - 1] ?? '') && /[\uDC00-\uDFFF]/.test(window[end] ?? '')) {
    end--
  }
  const text = window.slice(start, end)
  return {
    text,
    offset,
    nextOffset: offset + text.length < total ? offset + text.length : null,
    startLine,
    endLine: startLine + text.split('\n').length - 1
  }
}
