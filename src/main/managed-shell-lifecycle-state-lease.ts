import type { BigIntStats } from 'node:fs'
import { lstat, mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, isAbsolute } from 'node:path'

export const SHELL_LIFECYCLE_BINDING_ENV = '_ORCA_SHELL_LIFECYCLE_BINDING'
export const SHELL_LIFECYCLE_STATE_ENV = '_ORCA_SHELL_LIFECYCLE_STATE'
type LeaseIdentity = { dev: string; ino: string; dirDev: string; dirIno: string }
export type ShellLifecycleLeaseReceipt = LeaseIdentity & { path: string }
type Owner = LeaseIdentity & { claimed: boolean; prepared: boolean; pendingRelease: boolean }
const owned = new Map<string, Owner>()
const identity = (file: BigIntStats, dir: BigIntStats): LeaseIdentity => ({
  dev: String(file.dev),
  ino: String(file.ino),
  dirDev: String(dir.dev),
  dirIno: String(dir.ino)
})
const matches = (actual: LeaseIdentity, expected: LeaseIdentity) =>
  actual.dev === expected.dev &&
  actual.ino === expected.ino &&
  actual.dirDev === expected.dirDev &&
  actual.dirIno === expected.dirIno

export async function createShellLifecycleStateFile(): Promise<string | undefined> {
  let directory: string | undefined
  try {
    directory = await mkdtemp(join(tmpdir(), 'orca-shell-lifecycle-'))
    const path = join(directory, 'state')
    await writeFile(path, '', { flag: 'wx', mode: 0o600 })
    const file = await lstat(path, { bigint: true }),
      dir = await lstat(directory, { bigint: true })
    owned.set(path, {
      ...identity(file, dir),
      claimed: false,
      prepared: false,
      pendingRelease: false
    })
    return path
  } catch {
    if (directory) {
      try {
        await rmdir(directory)
      } catch {
        // A nonempty directory must be left alone when setup could not verify ownership.
      }
    }
    return undefined
  }
}

export function claimShellLifecycleStateFile(path: string | undefined): string | undefined {
  const owner = path ? owned.get(path) : undefined
  if (!owner) {
    return undefined
  }
  owner.claimed = true
  return path
}

export async function releaseShellLifecycleStateFile(
  path: string | undefined,
  unclaimedOnly = false
): Promise<void> {
  const owner = path ? owned.get(path) : undefined
  if (!path || !owner || (unclaimedOnly && owner.claimed)) {
    return
  }
  if (owner.prepared) {
    owner.pendingRelease = true
    return
  }
  owned.delete(path)
  try {
    const dir = await lstat(dirname(path), { bigint: true })
    if (String(dir.dev) !== owner.dirDev || String(dir.ino) !== owner.dirIno) {
      return
    }
    const file = await lstat(path, { bigint: true })
    if (!matches(identity(file, dir), owner)) {
      return
    }
    await unlink(path)
    await rmdir(dirname(path))
  } catch {
    // Temporary state may already be gone. Cleanup must not mask the terminal operation.
  }
}

export async function withShellLifecycleStateFile<T>(
  env: Record<string, string>,
  operation: () => Promise<T>
): Promise<T> {
  let path = env[SHELL_LIFECYCLE_STATE_ENV]
  if (!path && env[SHELL_LIFECYCLE_BINDING_ENV]) {
    const created = await createShellLifecycleStateFile()
    if (created) {
      path = created
      env[SHELL_LIFECYCLE_STATE_ENV] = created
    } else {
      delete env[SHELL_LIFECYCLE_BINDING_ENV]
    }
  }
  try {
    return await operation()
  } finally {
    await releaseShellLifecycleStateFile(path, true)
  }
}

export function trackShellLifecycleStateLease(
  env: Record<string, string>,
  completion: Promise<unknown>,
  exitEvidence?: { hasObservedExit: () => boolean }
) {
  const path = env[SHELL_LIFECYCLE_STATE_ENV]
  const owner = path ? owned.get(path) : undefined
  const release = () =>
    path && owner && owned.get(path) === owner && (!exitEvidence || exitEvidence.hasObservedExit())
      ? releaseShellLifecycleStateFile(path)
      : Promise.resolve()
  if (path && owner) {
    void completion.then(release)
  }
  return {
    path,
    binding: env[SHELL_LIFECYCLE_BINDING_ENV],
    claim: () => claimShellLifecycleStateFile(path),
    release
  }
}

export function prepareShellLifecycleStateLease(path: string | undefined) {
  const owner = path ? owned.get(path) : undefined
  if (!path || !owner) {
    return undefined
  }
  owner.prepared = true
  const receipt: ShellLifecycleLeaseReceipt = {
    path,
    dev: owner.dev,
    ino: owner.ino,
    dirDev: owner.dirDev,
    dirIno: owner.dirIno
  }
  return {
    receipt,
    async abort() {
      if (owned.get(path) !== owner) {
        return
      }
      owner.prepared = false
      if (owner.pendingRelease) {
        await releaseShellLifecycleStateFile(path)
      }
    },
    commit() {
      if (owned.get(path) === owner) {
        owned.delete(path)
      }
    }
  }
}

export async function validateShellLifecycleStateLease(
  value: unknown
): Promise<ShellLifecycleLeaseReceipt> {
  try {
    if (!value || typeof value !== 'object') {
      throw new Error('invalid receipt')
    }
    if (
      !('path' in value) ||
      typeof value.path !== 'string' ||
      !('dev' in value) ||
      typeof value.dev !== 'string' ||
      !('ino' in value) ||
      typeof value.ino !== 'string' ||
      !('dirDev' in value) ||
      typeof value.dirDev !== 'string' ||
      !('dirIno' in value) ||
      typeof value.dirIno !== 'string'
    ) {
      throw new Error('invalid receipt fields')
    }
    const receipt = {
      path: value.path,
      dev: value.dev,
      ino: value.ino,
      dirDev: value.dirDev,
      dirIno: value.dirIno
    }
    if (
      !isAbsolute(receipt.path) ||
      basename(receipt.path) !== 'state' ||
      !basename(dirname(receipt.path)).startsWith('orca-shell-lifecycle-')
    ) {
      throw new Error('invalid path')
    }
    if (
      ![receipt.dev, receipt.ino, receipt.dirDev, receipt.dirIno].every((part) =>
        /^\d+$/.test(part)
      )
    ) {
      throw new Error('invalid identity')
    }
    const file = await lstat(receipt.path, { bigint: true }),
      dir = await lstat(dirname(receipt.path), { bigint: true })
    const uid = process.getuid?.()
    if (
      uid === undefined ||
      !file.isFile() ||
      !dir.isDirectory() ||
      file.uid !== BigInt(uid) ||
      dir.uid !== BigInt(uid) ||
      (file.mode & 0o077n) !== 0n ||
      (file.mode & 0o600n) !== 0o600n ||
      (dir.mode & 0o077n) !== 0n ||
      !matches(identity(file, dir), receipt)
    ) {
      throw new Error('identity or permission mismatch')
    }
    return { path: receipt.path, ...identity(file, dir) }
  } catch {
    throw new Error('Invalid shell lifecycle lease')
  }
}

export function registerImportedShellLifecycleStateLease(
  receipt: ShellLifecycleLeaseReceipt
): void {
  owned.set(receipt.path, { ...receipt, claimed: true, prepared: false, pendingRelease: false })
}
