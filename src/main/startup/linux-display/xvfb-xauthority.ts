import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'

const FAMILY_LOCAL = 0x0100
const FAMILY_WILD = 0xffff
const MIT_MAGIC_COOKIE_NAME = 'MIT-MAGIC-COOKIE-1'

function encodeXauthField(value: Buffer): Buffer {
  const header = Buffer.allocUnsafe(2)
  header.writeUInt16BE(value.length, 0)
  return Buffer.concat([header, value])
}

function encodeXauthEntry(
  family: number,
  address: Buffer,
  displayNumber: string,
  cookie: Buffer
): Buffer {
  const familyBuf = Buffer.allocUnsafe(2)
  familyBuf.writeUInt16BE(family, 0)
  return Buffer.concat([
    familyBuf,
    encodeXauthField(address),
    encodeXauthField(Buffer.from(displayNumber, 'utf8')),
    encodeXauthField(Buffer.from(MIT_MAGIC_COOKIE_NAME, 'utf8')),
    encodeXauthField(cookie)
  ])
}

/** Encode standard binary Xauthority records (FamilyLocal + FamilyWild) for Xvfb `-auth`. */
export function encodeXauthorityFile(
  displayNumber: number,
  host: string = hostname(),
  cookie: Buffer = randomBytes(16)
): Buffer {
  const num = String(displayNumber)
  return Buffer.concat([
    encodeXauthEntry(FAMILY_LOCAL, Buffer.from(host, 'utf8'), num, cookie),
    encodeXauthEntry(FAMILY_WILD, Buffer.alloc(0), num, cookie)
  ])
}

function resolveXauthDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const uid = process.getuid?.() ?? 0
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim()
  const base = runtimeDir ? join(runtimeDir, 'orca-xvfb') : join(tmpdir(), `orca-xvfb-${uid}`)
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const stat = lstatSync(base)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid) {
    throw new Error(`Unsafe Xauthority directory: ${base}`)
  }
  return base
}

export function virtualDisplayAuthPath(
  displayNumber: number,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  try {
    const dir = resolveXauthDirectory(env)
    const file = join(dir, `xauth-${displayNumber}`)
    if (!existsSync(file)) {
      return null
    }
    const stat = lstatSync(file)
    const uid = process.getuid?.() ?? 0
    return stat.isFile() && !stat.isSymbolicLink() && stat.uid === uid ? file : null
  } catch {
    return null
  }
}

export function createVirtualDisplayAuthFile(
  displayNumber: number,
  env: NodeJS.ProcessEnv = process.env
): string {
  const dir = resolveXauthDirectory(env)
  const file = join(dir, `xauth-${displayNumber}`)
  try {
    unlinkSync(file)
  } catch {}
  writeFileSync(file, encodeXauthorityFile(displayNumber), { mode: 0o600, flag: 'wx' })
  return file
}

export function removeVirtualDisplayAuthFile(filePath: string | null): void {
  if (!filePath) {
    return
  }
  try {
    unlinkSync(filePath)
  } catch {}
}
