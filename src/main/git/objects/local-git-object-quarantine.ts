import { isWindowsAbsolutePathLike } from '../../../shared/file-access/cross-platform-path'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import {
  createGitObjectQuarantine,
  inheritedObjectStore,
  pathApiForGitPath,
  type GitObjectsDirectory,
  type ObserveQuarantinedTermination
} from '../../../shared/git/objects/git-object-quarantine'
import { offlineGitEnv } from '../command-runner/git-environment/git-process-env'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { resolveWslGuestPath } from '../../wsl/filesystem/wsl-guest-drive-path'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { usesHostGitForWslLinkedWorktree } from '../command-runner/host-routing/wsl-linked-worktree-git-routing'
import { readRepoCommonDirFromGit } from '../worktrees/catalog/worktree-list-reader'

export type LocalGitObjectQuarantine = {
  /** `env` is a full, offline process env for `gitExecFileAsync`, quarantined when bookkeeping succeeds.
   * Pass `observeTermination` as `observeChildTermination` so a killed command's scratch store outlives its tree. */
  run: <T>(
    command: (
      env: NodeJS.ProcessEnv,
      observeTermination: ObserveQuarantinedTermination
    ) => Promise<T>
  ) => Promise<T>
}

/** `objects/` in Git's spelling and, for WSL Git, translated to one the main process can open. */
export async function localGitObjectsDirectory(
  commonDir: string,
  wslDistro: string | undefined,
  signal?: AbortSignal
): Promise<GitObjectsDirectory> {
  const hostCommonDir =
    wslDistro && !isWindowsAbsolutePathLike(commonDir)
      ? toWindowsWslPath(commonDir, wslDistro)
      : commonDir
  // Why: Git < 2.31 prints a relative common dir, resolved against a `C:\` repo path; WSL Git needs its mount.
  const gitCommonDir = wslDistro
    ? await resolveWslGuestPath(wslDistro, commonDir, signal)
    : commonDir
  return {
    hostPath: pathApiForGitPath(hostCommonDir).join(hostCommonDir, 'objects'),
    gitPath: pathApiForGitPath(gitCommonDir).join(gitCommonDir, 'objects')
  }
}

const OBJECT_STORE_VARIABLES = ['GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']

/** The object-store variables local Git would inherit, or undefined when they cannot be mirrored. */
export function inheritedLocalObjectStore(
  wslDistro: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Pick<GitObjectsDirectory, 'inheritedAlternates'> | undefined {
  if (platform !== 'win32' || !wslDistro) {
    return inheritedObjectStore(env)
  }
  // Why: wsl.exe forwards only what WSLENV names, maybe path-translated (`/p`); skip rather than guess.
  const forwarded = new Set((env.WSLENV ?? '').split(':').map((token) => token.split('/')[0]))
  return OBJECT_STORE_VARIABLES.some((key) => forwarded.has(key) && env[key] !== undefined)
    ? undefined
    : {}
}

/** Scratch object store for throwaway Git writes on the local (native or WSL) host. */
export function createLocalGitObjectQuarantine(
  repoPath: string,
  options: {
    wslDistro?: string
    signal?: AbortSignal
    admissionTier?: GitAdmissionTier
    spawnOnWorkerThread?: boolean
  } = {},
  platform: NodeJS.Platform = process.platform
): LocalGitObjectQuarantine {
  // Why: only native POSIX owned groups prove the whole tree exited; Windows and WSL termination can
  // settle on the root alone, so there a killed command's scratch store stays for Git's gc.
  const treeTerminationProven = platform !== 'win32'
  const wslDistro = parseWslPath(repoPath)?.distro ?? options.wslDistro
  const quarantine = createGitObjectQuarantine(async () => {
    const inherited = inheritedLocalObjectStore(wslDistro)
    if (!inherited) {
      return undefined
    }
    const commonDir = await readRepoCommonDirFromGit(repoPath, {
      ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.spawnOnWorkerThread ? { spawnOnWorkerThread: true } : {}),
      ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
    })
    // Probe first to settle linked-worktree routing; host Git may need a different object-store spelling.
    if (!commonDir || usesHostGitForWslLinkedWorktree(repoPath, options.wslDistro)) {
      return undefined
    }
    return {
      ...(await localGitObjectsDirectory(commonDir, wslDistro, options.signal)),
      ...inherited
    }
  })
  return {
    run: (command) =>
      // Why offline: a lazy fetch inherits the alternate store and scans its refs, and a ref to a
      // missing object makes each fetch start another. The WSL runner injects these in the command.
      quarantine.run((env, observeTermination) =>
        command(
          offlineGitEnv(env ? { ...process.env, ...env } : process.env),
          treeTerminationProven ? observeTermination : () => {}
        )
      )
  }
}
