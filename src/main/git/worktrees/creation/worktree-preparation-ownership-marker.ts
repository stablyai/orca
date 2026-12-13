import { dirname, posix, win32 } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import {
  resolveWorktreeHostPath,
  type GitMetadataPathOptions
} from '../../../../shared/git/metadata/git-metadata-path'
import {
  parseWorktreePreparationIdOwnerPid,
  parseWorktreePreparationOwnerMachine,
  parseWorktreePreparationOwnerPid,
  WORKTREE_CREATE_PREPARATION_DIRECTORY,
  WORKTREE_CREATE_PREPARATION_MARKER_SUFFIX
} from '../../../../shared/worktree/creation/create-preparation'
import {
  lstatBigInt,
  readUtf8File,
  realpath,
  unlink
} from '../../../filesystem/asar-transparent-fs'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { canonicalWorktreePath } from '../catalog/worktree-path-comparison'
import { WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS } from '../worktree-operation-options'
import type { WorktreePreparationOperation } from './worktree-preparation-operation'

const MAX_OWNERSHIP_MARKER_BYTES = 4096n

function stripWin32Namespace(value: string): string {
  if (value.startsWith('\\\\?\\UNC\\')) {
    return `\\\\${value.slice('\\\\?\\UNC\\'.length)}`
  }
  return value.startsWith('\\\\?\\') ? value.slice('\\\\?\\'.length) : value
}

export async function canonicalPreparationHostKey(
  targetPath: string,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted()
  const hostPath = toHostFilesystemPath(targetPath)
  const resolved = await (
    signal ? waitForPromiseWithSignal(realpath(hostPath), signal) : realpath(hostPath)
  ).catch((error: unknown) => {
    if (signal?.aborted) {
      throw error
    }
    return targetPath
  })
  return canonicalWorktreePath(stripWin32Namespace(resolved))
}

export type PreparationCheckoutIdentity = { dev: bigint; ino: bigint; birthtimeNs: bigint }

export type PreparationOwnershipMarker = {
  version: 1
  preparationId: string
  pid: number
  machine: string
  repoCommonDir: string
  checkoutIdentity: string
  lockReason: string
}

export function formatPreparationCheckoutIdentity(identity: PreparationCheckoutIdentity): string {
  return `${identity.dev}:${identity.ino}:${identity.birthtimeNs}`
}

export function parsePreparationCheckoutIdentity(raw: string): PreparationCheckoutIdentity | null {
  const match = /^(\d+):(\d+):(\d+)\r?\n?$/.exec(raw)
  if (!match) {
    return null
  }
  const ino = BigInt(match[2])
  if (ino <= 0n) {
    return null
  }
  return { dev: BigInt(match[1]), ino, birthtimeNs: BigInt(match[3]) }
}

/** Resolve the sibling `.orca-prep.json` marker path for a checkout directly under `.orca-preparing/`. */
export function resolvePreparationOwnershipMarkerPath(
  worktreePath: string,
  options: GitMetadataPathOptions = {}
): { markerHostPath: string; preparationId: string } | null {
  const hostPath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostPath) {
    return null
  }
  const pathApi = isWindowsAbsolutePathLike(hostPath) ? win32 : posix
  const preparationId = pathApi.basename(hostPath)
  if (parseWorktreePreparationIdOwnerPid(preparationId) === null) {
    return null
  }
  const parentDir = pathApi.dirname(hostPath)
  if (pathApi.basename(parentDir) !== WORKTREE_CREATE_PREPARATION_DIRECTORY) {
    return null
  }
  return {
    markerHostPath: toHostFilesystemPath(
      pathApi.join(parentDir, `${preparationId}${WORKTREE_CREATE_PREPARATION_MARKER_SUFFIX}`)
    ),
    preparationId
  }
}

export async function writePreparationOwnershipMarker(
  lockPath: string,
  identity: PreparationCheckoutIdentity | null,
  context: {
    worktreePath: string
    lockReason: string
    options?: GitMetadataPathOptions
  },
  operation?: WorktreePreparationOperation
): Promise<void> {
  if (!identity) {
    return
  }
  const pid = parseWorktreePreparationOwnerPid(context.lockReason)
  const machine = parseWorktreePreparationOwnerMachine(context.lockReason)
  if (!pid || !machine) {
    return
  }
  const target = resolvePreparationOwnershipMarkerPath(context.worktreePath, context.options)
  if (!target || parseWorktreePreparationIdOwnerPid(target.preparationId) !== pid) {
    return
  }
  const commonDir = dirname(dirname(dirname(lockPath)))
  const timeout = AbortSignal.timeout(WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS)
  const readSignal = operation?.signal ? AbortSignal.any([operation.signal, timeout]) : timeout
  let canonicalCommon: string
  try {
    canonicalCommon = await canonicalPreparationHostKey(commonDir, readSignal)
  } catch {
    return
  }
  const payload: PreparationOwnershipMarker = {
    version: 1,
    preparationId: target.preparationId,
    pid,
    machine,
    repoCommonDir: canonicalCommon,
    checkoutIdentity: formatPreparationCheckoutIdentity(identity),
    lockReason: context.lockReason
  }
  const writing = writeFile(target.markerHostPath, `${JSON.stringify(payload)}\n`, {
    flag: 'wx'
  }).catch(() => {})
  await (operation ? operation.trackWriter(writing) : writing)
}

export async function unlinkPreparationOwnershipMarker(
  worktreePath: string,
  expectedLockReason?: string,
  options: GitMetadataPathOptions = {}
): Promise<void> {
  if (!expectedLockReason) {
    return
  }
  const target = resolvePreparationOwnershipMarkerPath(worktreePath, options)
  if (!target) {
    return
  }
  try {
    const stat = await lstatBigInt(target.markerHostPath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_OWNERSHIP_MARKER_BYTES) {
      return
    }
    const marker = parsePreparationOwnershipMarker(await readUtf8File(target.markerHostPath))
    if (
      !marker ||
      marker.preparationId !== target.preparationId ||
      marker.lockReason !== expectedLockReason
    ) {
      return
    }
    await unlink(target.markerHostPath)
  } catch {
    // Best-effort marker cleanup must never mask checkout removal or finalization.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function parsePreparationOwnershipMarker(raw: string): PreparationOwnershipMarker | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return null
    }
    const { version, preparationId, pid, machine, repoCommonDir, checkoutIdentity, lockReason } =
      parsed
    if (
      version !== 1 ||
      typeof preparationId !== 'string' ||
      typeof pid !== 'number' ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      typeof machine !== 'string' ||
      !machine ||
      typeof repoCommonDir !== 'string' ||
      !repoCommonDir ||
      typeof checkoutIdentity !== 'string' ||
      parsePreparationCheckoutIdentity(checkoutIdentity) === null ||
      typeof lockReason !== 'string' ||
      parseWorktreePreparationIdOwnerPid(preparationId) !== pid ||
      parseWorktreePreparationOwnerPid(lockReason) !== pid ||
      parseWorktreePreparationOwnerMachine(lockReason) !== machine
    ) {
      return null
    }
    return {
      version: 1,
      preparationId,
      pid,
      machine,
      repoCommonDir,
      checkoutIdentity,
      lockReason
    }
  } catch {
    return null
  }
}
