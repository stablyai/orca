import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { readdir, rmdir, unlink } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  findAbandonedXauthFiles,
  processNamespaceToken,
  xauthFileName
} from './abandoned-xauth-files'

const FAMILY_LOCAL = 0x0100
const FAMILY_WILD = 0xffff
const MIT_MAGIC_COOKIE_NAME = 'MIT-MAGIC-COOKIE-1'
const RUNTIME_DIR_NAME = 'orca-xvfb'
const EPHEMERAL_DIR_PREFIX = 'orca-xvfb-'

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

export function parseXvfbAuthArgFromCmdline(cmdline: Buffer | string): string | null {
  const text = Buffer.isBuffer(cmdline) ? cmdline.toString('utf8') : cmdline
  const args = text.split('\0')
  for (let i = 0; i < args.length - 1; i += 1) {
    if (args[i] === '-auth') {
      const candidate = args[i + 1]?.trim()
      return candidate ? candidate : null
    }
  }
  return null
}

function isPrivateOwnedAuthFile(filePath: string, uid: number = process.getuid?.() ?? 0): boolean {
  try {
    const stat = lstatSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== uid) {
      return false
    }
    return process.platform === 'win32' || (stat.mode & 0o077) === 0
  } catch {
    return false
  }
}

export function readRunningXvfbAuthPath(
  pid: number,
  readCmdline: (targetPid: number) => Buffer | string = (targetPid) =>
    readFileSync(`/proc/${targetPid}/cmdline`)
): string | null {
  try {
    const authPath = parseXvfbAuthArgFromCmdline(readCmdline(pid))
    if (!authPath) {
      return null
    }
    return isPrivateOwnedAuthFile(authPath) ? authPath : null
  } catch {
    return null
  }
}

function* xauthDirectoryCandidates(env: NodeJS.ProcessEnv): Generator<string> {
  const uid = process.getuid?.() ?? 0
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim()
  if (runtimeDir) {
    const candidate = join(runtimeDir, RUNTIME_DIR_NAME)
    try {
      mkdirSync(candidate, { recursive: true, mode: 0o700 })
      const stat = lstatSync(candidate)
      if (stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid) {
        if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
          chmodSync(candidate, 0o700)
        }
        yield candidate
      }
    } catch {
      // Unwritable or missing XDG_RUNTIME_DIR falls back to a private mkdtemp directory.
    }
  }
  yield mkdtempSync(join(tmpdir(), EPHEMERAL_DIR_PREFIX))
}

export function createVirtualDisplayAuthFile(
  displayNumber: number,
  env: NodeJS.ProcessEnv = process.env
): string {
  const fileName = xauthFileName(displayNumber, processNamespaceToken(), process.pid)
  let writeError: unknown
  for (const dir of xauthDirectoryCandidates(env)) {
    const file = join(dir, fileName)
    try {
      writeFileSync(file, encodeXauthorityFile(displayNumber), { mode: 0o600, flag: 'wx' })
      return file
    } catch (error) {
      // An existing runtime directory can still be read-only or full.
      writeError = error
    }
  }
  throw writeError
}

/** Xvfb outlives the serve that started it, so a later managed start clears the file it left behind. */
export async function removeAbandonedVirtualDisplayAuthFiles(
  liveAuthFile: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim()
  const ephemeralDirs = (await readdir(tmpdir()).catch(() => []))
    .filter((name) => name.startsWith(EPHEMERAL_DIR_PREFIX))
    .map((name) => join(tmpdir(), name))
  const directories = [
    ...(runtimeDir ? [join(runtimeDir, RUNTIME_DIR_NAME)] : []),
    ...ephemeralDirs
  ]
  for (const file of await findAbandonedXauthFiles(directories, liveAuthFile)) {
    await unlink(file).catch(() => {})
    if (ephemeralDirs.includes(dirname(file))) {
      await rmdir(dirname(file)).catch(() => {})
    }
  }
}

export function removeVirtualDisplayAuthFile(filePath: string | null): void {
  if (!filePath) {
    return
  }
  try {
    unlinkSync(filePath)
  } catch {}
  const parent = dirname(filePath)
  if (dirname(parent) === tmpdir() && basename(parent).startsWith(EPHEMERAL_DIR_PREFIX)) {
    try {
      rmdirSync(parent)
    } catch {}
  }
}
