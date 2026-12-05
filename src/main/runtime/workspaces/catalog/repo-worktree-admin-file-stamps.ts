import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

export const MISSING = '-'
const PATH_SEP = path.sep

export function joinLeaf(dir: string, leaf: string): string {
  const len = dir.length
  if (len === 0) {
    return leaf
  }
  const last = dir.charCodeAt(len - 1)
  if (last === 0x2f || (PATH_SEP === '\\' && last === 0x5c)) {
    return `${dir}${leaf}`
  }
  return `${dir}${PATH_SEP}${leaf}`
}

function isAsciiWhitespace(b: number): boolean {
  return b === 0x20 || (b >= 0x09 && b <= 0x0d)
}

function decodeTrimmedUtf8(buf: Buffer): string {
  let start = 0
  let end = buf.length
  while (start < end && isAsciiWhitespace(buf[start])) {
    start += 1
  }
  while (end > start && isAsciiWhitespace(buf[end - 1])) {
    end -= 1
  }
  if (start === end) {
    return ''
  }
  const text = buf.toString('utf8', start, end)
  return buf[start] >= 0x80 || buf[end - 1] >= 0x80 ? text.trim() : text
}

export async function readTrimmedFile(filePath: string): Promise<string | null> {
  try {
    const trimmed = decodeTrimmedUtf8(await readFile(filePath))
    return trimmed.length > 0 ? trimmed : null
  } catch (err) {
    if (isMissingEntryError(err)) {
      return null
    }
    throw err
  }
}

export async function readFileStamp(filePath: string): Promise<string> {
  try {
    const stats = await stat(filePath)
    return `${stats.mtimeMs}:${stats.size}`
  } catch (err) {
    if (isMissingEntryError(err)) {
      return MISSING
    }
    throw err
  }
}

export async function readExistenceStamp(targetPath: string): Promise<string> {
  try {
    await stat(targetPath)
    return 'y'
  } catch (err) {
    if (isMissingEntryError(err)) {
      return 'n'
    }
    throw err
  }
}

export function isMissingEntryError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
