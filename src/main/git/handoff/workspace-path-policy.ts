import type { BigIntStats } from 'node:fs'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import { hasErrorCode } from '#shared/errors/errno-code'

export const MAX_FILES = 20_000
export const MAX_BLOB_BYTES = 16 * 1024 * 1024
export const MAX_TREE_BYTES = 256 * 1024 * 1024
export const MAX_GIT_OUTPUT = 32 * 1024 * 1024

type Refusal =
  | 'UNSUPPORTED_REPOSITORY'
  | 'UNSUPPORTED_INDEX'
  | 'UNSUPPORTED_INDEX_VERSION'
  | 'UNSUPPORTED_ATTRIBUTES'
  | 'UNSUPPORTED_PATH'
  | 'UNSUPPORTED_FILE'
  | 'UNSUPPORTED_SUBTREE'
  | 'SENSITIVE_CONTENT'
  | 'SOURCE_BUSY_OR_UNKNOWN'
  | 'SOURCE_CHANGED'
  | 'LIMIT_EXCEEDED'
  | 'CAPTURE_FAILED'

export class WorkspaceCaptureError extends Error {
  constructor(readonly code: Refusal) {
    super(code)
    this.name = 'WorkspaceCaptureError'
  }
}

export function refuse(code: Refusal): never {
  throw new WorkspaceCaptureError(code)
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function decodeGitBytes(bytes: Buffer): string {
  try {
    return utf8.decode(bytes)
  } catch {
    return refuse('UNSUPPORTED_PATH')
  }
}

export function nulRecords(
  bytes: Buffer,
  limit = MAX_FILES,
  { allowEmpty = false } = {}
): Buffer[] {
  const records: Buffer[] = []
  for (let start = 0; start < bytes.length;) {
    const end = bytes.indexOf(0, start)
    if (end === -1 || (end === start && !allowEmpty)) {
      refuse('CAPTURE_FAILED')
    }
    if (records.length === limit) {
      refuse('LIMIT_EXCEEDED')
    }
    records.push(bytes.subarray(start, end))
    start = end + 1
  }
  return records
}

const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/i
const gitMetadata = /^(?:\.git|git~[0-9]+|\.gitmodules|\.lfsconfig)$/i
const sensitiveName =
  /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|\.pypirc|\.ssh|\.aws|\.kube|\.gnupg|\.azure|gcloud|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|credentials(?:\.json)?|.*\.(?:key|pem|p12|pfx|ppk|jks|keystore))$/i

export function workspacePath(bytes: Buffer, checkSensitive = true): string {
  const name = decodeGitBytes(bytes)
  const parts = name.split('/')
  if (bytes.length > 1024 || parts.length > 64) {
    refuse('LIMIT_EXCEEDED')
  }
  for (const part of parts) {
    const alias = part.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    if (
      !alias ||
      /[\\:*?"<>|/\p{Cc}\p{Cf}]/u.test(part) ||
      /[\\:*?"<>|/\p{Cc}]/u.test(alias) ||
      /[. ]$/.test(alias) ||
      Buffer.byteLength(part) > 255 ||
      deviceName.test(alias) ||
      gitMetadata.test(alias)
    ) {
      refuse('UNSUPPORTED_PATH')
    }
    if (checkSensitive && sensitiveName.test(alias)) {
      refuse('SENSITIVE_CONTENT')
    }
  }
  return name
}

export function checkTreePaths(paths: Iterable<string>): void {
  const nodes = new Map<string, { spelling: string; leaf: boolean }>()
  let leaves = 0
  for (const name of paths) {
    if (++leaves > MAX_FILES) {
      refuse('LIMIT_EXCEEDED')
    }
    const parts = name.split('/')
    let spelling = ''
    for (const [index, part] of parts.entries()) {
      spelling += index === 0 ? part : `/${part}`
      const key = spelling
        .normalize('NFKC')
        .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
        .toUpperCase()
        .normalize('NFKC')
      const leaf = index === parts.length - 1
      const existing = nodes.get(key)
      if (existing && (existing.spelling !== spelling || existing.leaf || leaf)) {
        refuse('UNSUPPORTED_PATH')
      }
      nodes.set(key, { spelling, leaf })
    }
  }
}

export function checkBlob(bytes: Buffer): void {
  const prefix = bytes.subarray(0, 256).toString('latin1')
  if (
    /^version https:\/\/(?:git-lfs\.github\.com|hawser\.github\.com)\/spec\/v1(?:\r?\n|$)/.test(
      prefix
    )
  ) {
    refuse('UNSUPPORTED_FILE')
  }
}

export async function lstatIfPresent(file: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(file, { bigint: true })
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      throw error
    }
    return undefined
  }
}

export function fileStamp(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.mode}:${info.nlink}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

export async function directoryStamp(dir: string, device?: bigint): Promise<string> {
  const info = await lstat(dir, { bigint: true })
  if (
    !info.isDirectory() ||
    (device !== undefined && device !== info.dev) ||
    (await realpath(dir)) !== dir
  ) {
    refuse('UNSUPPORTED_PATH')
  }
  return `${info.dev}:${info.ino}:${info.mode}`
}

export async function readRegularFile(
  file: string,
  info: BigIntStats,
  limit: number
): Promise<Buffer> {
  if (
    !info.isFile() ||
    info.nlink !== 1n ||
    (info.mode & 0o7000n) !== 0n ||
    (info.mode & 0o444n) === 0n
  ) {
    refuse('UNSUPPORTED_FILE')
  }
  if (info.size > BigInt(limit)) {
    refuse('LIMIT_EXCEEDED')
  }
  const parent = path.dirname(file)
  const parentStamp = await directoryStamp(parent)
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const expected = fileStamp(info)
    if (fileStamp(await handle.stat({ bigint: true })) !== expected) {
      refuse('SOURCE_CHANGED')
    }
    const bytes = Buffer.alloc(Number(info.size))
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) {
        refuse('SOURCE_CHANGED')
      }
      offset += bytesRead
    }
    const current = await lstatIfPresent(file)
    if (
      !current ||
      fileStamp(current) !== expected ||
      fileStamp(await handle.stat({ bigint: true })) !== expected ||
      (await directoryStamp(parent)) !== parentStamp
    ) {
      refuse('SOURCE_CHANGED')
    }
    return bytes
  } finally {
    await handle.close()
  }
}
