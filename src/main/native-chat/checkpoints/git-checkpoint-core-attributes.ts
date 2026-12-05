import { constants as fsConstants } from 'node:fs'
import { open, realpath, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  assertSafeWslPosixPath,
  fsErrorCode,
  guardGitInfoAttributes,
  inspectSymlinkChain,
  isAbsentFsError,
  isPathInAnyMutableWorktree,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { isSafeWslHostPosixPath, toHostFsPath } from './git-checkpoint-path-containment'

const MAX_CORE_ATTRIBUTES_BYTES = 16 * 1024 * 1024
const COPY_CHUNK_BYTES = 64 * 1024

function assertRegularAttrFile(info: { isFile: () => boolean; size: number }, hostPath: string) {
  if (!info.isFile()) {
    throw new Error(
      `Cannot restore checkpoint: core.attributesFile is not a regular file: ${hostPath}`
    )
  }
  if (info.size > MAX_CORE_ATTRIBUTES_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: core.attributesFile exceeds ${MAX_CORE_ATTRIBUTES_BYTES} bytes.`
    )
  }
}

async function copyBoundedCoreAttributes(
  hostSourcePath: string,
  hostDestPath: string
): Promise<boolean> {
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(hostSourcePath)
  } catch (error) {
    if (isAbsentFsError(error)) {
      return false
    }
    throw error
  }
  // Treat directories and character devices (e.g. /dev/null) as empty attributes files like Git does.
  if (info.isDirectory() || info.isCharacterDevice()) {
    return false
  }
  assertRegularAttrFile(info, hostSourcePath)
  let src: Awaited<ReturnType<typeof open>>
  try {
    src = await open(hostSourcePath, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0))
  } catch (error) {
    if (isAbsentFsError(error) || fsErrorCode(error) === 'EISDIR') {
      return false
    }
    throw error
  }
  let dst: Awaited<ReturnType<typeof open>> | null = null
  try {
    const fdInfo = await src.stat()
    if (fdInfo.isDirectory() || fdInfo.isCharacterDevice()) {
      return false
    }
    assertRegularAttrFile(fdInfo, hostSourcePath)
    dst = await open(
      hostDestPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC,
      0o600
    )
    const buf = Buffer.allocUnsafe(COPY_CHUNK_BYTES)
    let totalBytes = 0
    for (;;) {
      const { bytesRead } = await src.read(buf, 0, COPY_CHUNK_BYTES, null)
      if (bytesRead === 0) {
        break
      }
      totalBytes += bytesRead
      if (totalBytes > MAX_CORE_ATTRIBUTES_BYTES) {
        throw new Error(
          `Cannot restore checkpoint: core.attributesFile exceeds ${MAX_CORE_ATTRIBUTES_BYTES} bytes.`
        )
      }
      await dst.write(buf, 0, bytesRead)
    }
    return true
  } catch (error) {
    await dst?.close().catch(() => {})
    dst = null
    await rm(hostDestPath, { force: true }).catch(() => {})
    throw error
  } finally {
    await Promise.all([dst?.close().catch(() => {}), src.close().catch(() => {})])
  }
}

function readNulValue(stdout: string): string {
  const nul = stdout.indexOf('\0')
  return nul === -1 ? stdout : stdout.slice(0, nul)
}

async function resolveCoreAttributesCandidate(input: {
  topTarget: CheckpointGitTarget
  topLevel: string
  wslDistro: string | undefined
}): Promise<{ hostPath: string; isExplicit: boolean } | null> {
  const configResult = await runCheckpointGit(
    input.topTarget,
    ['config', '--null', '--type=path', '--get', 'core.attributesFile'],
    { allowNonZeroExit: true }
  )
  if (configResult.exitCode > 1) {
    throw new Error(
      configResult.stderr.trim() || 'Could not inspect core.attributesFile during restore.'
    )
  }
  if (configResult.exitCode === 0) {
    const raw = readNulValue(configResult.stdout)
    if (!raw) {
      return null
    }
    if (input.wslDistro) {
      const resolvedPosix = path.posix.resolve(input.topLevel, raw)
      assertSafeWslPosixPath(resolvedPosix, input.wslDistro, 'core.attributesFile')
      return { hostPath: toHostFsPath(resolvedPosix, input.wslDistro), isExplicit: true }
    }
    const hostPath = path.isAbsolute(raw) ? raw : `${input.topLevel}${path.sep}${raw}`
    return { hostPath, isExplicit: true }
  }
  if (input.wslDistro) {
    const defaultResult = await runCheckpointGit(
      input.topTarget,
      [
        'config',
        '--null',
        '--type=path',
        '--default',
        '~/.config/git/attributes',
        '--get',
        'core.attributesFile'
      ],
      { allowNonZeroExit: true }
    )
    const raw = defaultResult.exitCode === 0 ? readNulValue(defaultResult.stdout) : ''
    if (!raw) {
      return null
    }
    const resolvedPosix = path.posix.resolve(input.topLevel, raw)
    if (!isSafeWslHostPosixPath(resolvedPosix)) {
      const rel = path.posix.relative(path.posix.resolve(input.topLevel), resolvedPosix)
      if (rel === '' || (!rel.startsWith('../') && rel !== '..' && !path.posix.isAbsolute(rel))) {
        assertSafeWslPosixPath(resolvedPosix, input.wslDistro, 'default attributes file')
      }
      return null
    }
    return { hostPath: toHostFsPath(resolvedPosix, input.wslDistro), isExplicit: false }
  }
  const xdg = process.env.XDG_CONFIG_HOME
  const home = process.env.HOME || (process.platform === 'win32' ? process.env.USERPROFILE : '')
  const xdgBase = xdg ? (path.isAbsolute(xdg) ? xdg : `${input.topLevel}${path.sep}${xdg}`) : null
  const hostPath = xdgBase
    ? `${xdgBase}${path.sep}git${path.sep}attributes`
    : home
      ? `${home}${path.sep}.config${path.sep}git${path.sep}attributes`
      : null
  return hostPath ? { hostPath, isExplicit: false } : null
}

export type LiveCoreAttributesSnapshot = {
  hasSnapshot: boolean
  relFromTop: string | null
  inExtraWorktree: boolean
  policyFiles: string[]
  worktreeRoot: WorktreeRootBounds
}

/** Guard `.git/info/attributes` symlinks and snapshot pre-restore `core.attributesFile` before any disk mutation. */
export async function snapshotLiveCoreAttributes(input: {
  topTarget: CheckpointGitTarget
  topLevel: string
  wslDistro: string | undefined
  localCommonDir: string | null
  coreAttrsPath: string
  extraWorktreeRoots?: readonly WorktreeRootBounds[]
}): Promise<LiveCoreAttributesSnapshot> {
  if (input.wslDistro) {
    assertSafeWslPosixPath(input.topLevel, input.wslDistro, 'workspace root')
  }
  const realTopLevel = await realpath(toHostFsPath(input.topLevel, input.wslDistro))
  const { realCommonDir, policyFiles } = await guardGitInfoAttributes({
    topTarget: input.topTarget,
    realTopLevel,
    wslDistro: input.wslDistro,
    localCommonDir: input.localCommonDir,
    extraWorktreeRoots: input.extraWorktreeRoots
  })
  const ownRoot: WorktreeRootBounds = { realTopLevel, realCommonDir }
  const empty = {
    hasSnapshot: false,
    relFromTop: null,
    inExtraWorktree: false,
    policyFiles,
    worktreeRoot: ownRoot
  }
  const candidate = await resolveCoreAttributesCandidate(input)
  if (!candidate) {
    return empty
  }
  const chain = await inspectSymlinkChain(candidate.hostPath, input.wslDistro)
  const extraRoots = input.extraWorktreeRoots ?? []
  const allRoots: WorktreeRootBounds[] = [ownRoot, ...extraRoots]
  const checkedPaths = [...chain.symlinkHops, chain.finalPath]
  const anyHopInWorktree = checkedPaths.some((p) => isPathInAnyMutableWorktree(allRoots, p))
  if (!candidate.isExplicit && !anyHopInWorktree) {
    return empty
  }
  const finalInOwnWorktree = isPathInAnyMutableWorktree([ownRoot], chain.finalPath)
  const relFromTop = finalInOwnWorktree
    ? path.relative(realTopLevel, chain.finalPath).split(path.sep).join('/') || null
    : null
  const inExtraWorktree =
    extraRoots.length > 0 &&
    checkedPaths.some(
      (p) => isPathInAnyMutableWorktree(allRoots, p) && !isPathInAnyMutableWorktree([ownRoot], p)
    )
  const mergedPolicyFiles = [
    ...new Set([
      ...policyFiles,
      candidate.hostPath,
      ...chain.symlinkHops,
      ...(chain.exists ? [chain.finalPath] : [])
    ])
  ]
  const hasSnapshot = await copyBoundedCoreAttributes(
    chain.exists ? chain.finalPath : candidate.hostPath,
    toHostFsPath(input.coreAttrsPath, input.wslDistro)
  )
  return {
    hasSnapshot,
    relFromTop,
    inExtraWorktree,
    policyFiles: mergedPolicyFiles,
    worktreeRoot: ownRoot
  }
}

/** Resolve extra `-c core.attributesFile=...` to union into checkpoint-side tracked filtering so reverse transitions cannot overwrite LFS payloads while never loosening live LFS protection. */
export async function prepareCheckpointCoreAttributesArgs(input: {
  topTarget: CheckpointGitTarget
  commitOid: string
  cwdPrefix: string
  coreAttrsRelFromTop: string | null
  inExtraWorktree: boolean
  longPaths: readonly string[]
  wslDistro: string | undefined
  checkpointCoreAttrsPath: string
  liveAttrsGitArgs: readonly string[]
}): Promise<readonly string[]> {
  if (!input.coreAttrsRelFromTop) {
    return input.inExtraWorktree ? input.liveAttrsGitArgs : []
  }
  if (!input.coreAttrsRelFromTop.startsWith(input.cwdPrefix)) {
    return []
  }
  const lsResult = await runCheckpointGit(
    input.topTarget,
    [
      '--literal-pathspecs',
      ...input.longPaths,
      'ls-tree',
      '-l',
      '-z',
      input.commitOid,
      '--',
      input.coreAttrsRelFromTop
    ],
    { allowNonZeroExit: true }
  )
  if (lsResult.exitCode !== 0) {
    throw new Error(
      lsResult.stderr.trim() || 'Could not inspect checkpoint core.attributesFile during restore.'
    )
  }
  const record = lsResult.stdout.split('\0').find((entry) => entry.length > 0)
  const tab = record ? record.indexOf('\t') : -1
  if (!record || tab === -1) {
    return []
  }
  const [mode = '', type = '', oid = '', rawSize = ''] = record.slice(0, tab).trim().split(/\s+/)
  if (
    (mode !== '100644' && mode !== '100755') ||
    type !== 'blob' ||
    !/^[0-9a-f]{40,64}$/.test(oid)
  ) {
    return []
  }
  const size = Number(rawSize)
  if (!Number.isFinite(size) || size < 0 || size > MAX_CORE_ATTRIBUTES_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: checkpoint core.attributesFile exceeds ${MAX_CORE_ATTRIBUTES_BYTES} bytes.`
    )
  }
  const blob = await runCheckpointGit(input.topTarget, ['cat-file', 'blob', oid], {
    maxBuffer: MAX_CORE_ATTRIBUTES_BYTES + 1024
  })
  await writeFile(toHostFsPath(input.checkpointCoreAttrsPath, input.wslDistro), blob.stdout, {
    encoding: 'utf8',
    mode: 0o600
  })
  return ['-c', `core.attributesFile=${input.checkpointCoreAttrsPath}`]
}
