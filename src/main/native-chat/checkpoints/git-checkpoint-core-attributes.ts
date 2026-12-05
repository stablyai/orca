import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  buildWslCapturedLoginShellCommand,
  buildWslExecArgs
} from '../../../shared/shell/wsl/wsl-login-shell-command'
import {
  assertSafeWslPosixPath,
  guardGitInfoAttributes,
  inspectSymlinkChain,
  isPathInAnyMutableWorktree,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import { copyBoundedCoreAttributes } from './git-checkpoint-core-attributes-snapshot'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { isSafeWslHostPosixPath, toHostFsPath } from './git-checkpoint-path-containment'
export { prepareCheckpointCoreAttributesArgs } from './git-checkpoint-core-attributes-snapshot'

const WSL_XDG_PROBE_TIMEOUT_MS = 5_000

function readNulValue(stdout: string): string {
  const nul = stdout.indexOf('\0')
  return nul === -1 ? stdout : stdout.slice(0, nul)
}

async function resolveWslGuestXdgConfigHome(distro: string): Promise<string | null> {
  if (process.platform !== 'win32') {
    return process.env.XDG_CONFIG_HOME || null
  }
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const captured = buildWslCapturedLoginShellCommand('printf "%s" "${XDG_CONFIG_HOME:-}"')
  const result = await runProcess({
    program: path.join(systemRoot, 'System32', 'wsl.exe'),
    args: buildWslExecArgs(distro, ['sh', '-lc', captured.command]),
    env: { ...process.env, WSL_UTF8: '1' },
    cwd: systemRoot,
    timeoutMs: WSL_XDG_PROBE_TIMEOUT_MS,
    maxOutputBytes: 8 * 1024
  })
  if (result.timedOut || result.code !== 0) {
    return null
  }
  const value = captured.readStdout(result.stdout)
  return value && !/[\0\r\n]/.test(value) ? value : null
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
    return {
      hostPath: path.isAbsolute(raw) ? raw : `${input.topLevel}${path.sep}${raw}`,
      isExplicit: true
    }
  }
  if (input.wslDistro) {
    const guestXdg = await resolveWslGuestXdgConfigHome(input.wslDistro)
    let resolvedPosix = guestXdg
      ? path.posix.resolve(input.topLevel, guestXdg, 'git', 'attributes')
      : ''
    if (!resolvedPosix) {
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
      resolvedPosix = raw ? path.posix.resolve(input.topLevel, raw) : ''
    }
    if (!resolvedPosix) {
      return null
    }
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
    ...new Set([...policyFiles, candidate.hostPath, ...chain.symlinkHops, chain.finalPath])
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
