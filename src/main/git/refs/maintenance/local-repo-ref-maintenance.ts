import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { RepoRefMaintenance } from '../../../../shared/git/maintenance/repo-ref-maintenance'
import {
  PACK_REFS_ARGS,
  PACK_REFS_TIMEOUT_MS,
  RefMaintenanceRepoLocked,
  type PackedRefsLockReporter,
  type RepoRefMaintenanceOptions,
  type RepoRefMaintenanceTarget
} from '../../../../shared/git/maintenance/repo-ref-maintenance-policy'
import {
  isWslUncPath,
  toWindowsWslPath,
  wslDistroForCommand
} from '../../../../shared/file-access/wsl-paths'
import { withSpan } from '../../../observability/tracer'
import { PackRefsLockOwnership } from './pack-refs-lock-ownership'
import {
  clearRepoPackIndexMaintenanceCache,
  isUnsetGitConfigError,
  maintainRepoPackIndex
} from './repo-pack-index-maintenance'
import { isGitAutoMaintenanceDisabled, withoutLegacyGitConfigEnv } from './repo-pack-repack-guards'
export { isGitAutoMaintenanceDisabled } from './repo-pack-repack-guards'
import { isMappedDriveClassificationVerified } from './repo-pack-repack-store'
import { PACK_REPACK_THRESHOLD, repackRepoPacks } from './repo-pack-repack-maintenance'
import { isPackStoreBelowThreshold } from './repo-pack-index-state'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { localGitRuntimeDistro } from '../../command-runner/host-routing/local-git-runtime-route'
import {
  assertWslUncPathRunning,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { readRepoCommonDirFromGit } from '../../worktrees/catalog/worktree-list-reader'

// Maintain native/WSL repos locally; SSH maintenance belongs on its execution host.

export type RepoMaintenanceActivityProbe = () => boolean
export type RepoMaintenanceRepoAgentBusyProbe = (repoPath: string, repoKey: string) => boolean

const REPO_BUSY_PROBE_MAX = 64

let activityProbe: RepoMaintenanceActivityProbe | null = null
let packIndexActivityProbe: RepoMaintenanceActivityProbe | null = null
let repoAgentBusyProbe: RepoMaintenanceRepoAgentBusyProbe | null = null
let shared: RepoRefMaintenance | null = null
let activePackRepackTermination: Promise<void> | null = null
// All arming paths must share the current per-repo busy probe.
const repoBusyProbes = new Map<string, () => boolean>()

/** Register the owner of "this repo has a fetch in flight" for `key`. */
export function setRepoRefMaintenanceBusyProbe(key: string, probe: () => boolean): void {
  repoBusyProbes.delete(key)
  repoBusyProbes.set(key, probe)
  while (repoBusyProbes.size > REPO_BUSY_PROBE_MAX) {
    const oldest = repoBusyProbes.keys().next()
    if (oldest.done) {
      break
    }
    repoBusyProbes.delete(oldest.value)
  }
}

/** The main entry point supplies agent, battery, creation and quit activity unavailable in the Git layer. */
export function setRepoMaintenanceActivityProbe(
  probe: RepoMaintenanceActivityProbe | null,
  packIndexProbe: RepoMaintenanceActivityProbe | null = probe,
  perRepoAgentBusyProbe: RepoMaintenanceRepoAgentBusyProbe | null = null
): void {
  activityProbe = probe
  packIndexActivityProbe = packIndexProbe
  repoAgentBusyProbe = perRepoAgentBusyProbe
}

function isDisabled(): boolean {
  return process.env.TOPO_DISABLE_REPO_REF_MAINTENANCE === '1'
}

function localMaintenanceOptions(): RepoRefMaintenanceOptions {
  return {
    // Without the app activity gate, defer maintenance.
    isBusy: () => activityProbe?.() ?? true,
    isPackIndexBusy: () => packIndexActivityProbe?.() ?? true,
    observe: (attempt) =>
      withSpan('repo.ref_maintenance', (span) => attempt(span), {
        attributes: { kind: 'git', 'repo.maintenance_host': 'local' }
      }),
    onError: (error) => {
      console.warn('[repo-ref-maintenance] attempt failed:', error)
    }
  }
}

export function getLocalRepoRefMaintenance(): RepoRefMaintenance {
  shared ??= new RepoRefMaintenance(localMaintenanceOptions())
  return shared
}

/** Cancel timers and await the rewrite window and any admitted pack maintenance; never kill writers mid-write. */
export function disposeLocalRepoRefMaintenance(): Promise<void> {
  const settling = Promise.all([
    shared?.awaitPackedRefsLockRelease() ?? Promise.resolve(),
    activePackRepackTermination ?? Promise.resolve()
  ]).then(() => {})
  shared?.dispose()
  shared = null
  activePackRepackTermination = null
  repoBusyProbes.clear()
  clearRepoPackIndexMaintenanceCache()
  return settling
}

/** Wait out packed-refs rewrites before ref work; killing the pack can strand persistent per-ref locks. */
export async function withRepoRefMaintenancePaused<T>(
  reason: string,
  run: () => Promise<T>,
  releaseAfter?: () => Promise<void> | null
): Promise<T> {
  // Pause even before arming: run may schedule maintenance. Recreated shutdown instances fail closed.
  const release = await getLocalRepoRefMaintenance().pause(reason)
  try {
    return await run()
  } finally {
    const termination = releaseAfter?.()
    if (termination) {
      void termination.then(release, release)
    } else {
      release()
    }
  }
}

/** Wait out a `packed-refs` rewrite without holding the window open. For shutdown. */
export function awaitPackedRefsLockRelease(): Promise<void> {
  return shared ? shared.awaitPackedRefsLockRelease() : Promise.resolve()
}

/** User ref work postpones every repo; resolving one would add a probe to the interactive path. */
export function postponeRepoRefMaintenance(): void {
  shared?.postponeAll()
}

/** Translate WSL Git's common dir to a UNC refs directory the main process can enumerate. */
function refsDirectoryForMainProcess(commonDir: string, wslDistro: string | undefined): string {
  if (wslDistro && !isWslUncPath(commonDir) && !isWindowsAbsolutePathLike(commonDir)) {
    return win32.join(toWindowsWslPath(commonDir, wslDistro), 'refs')
  }
  // Decided by path syntax, not by platform: `win32.isAbsolute` accepts POSIX paths too.
  return (isWindowsAbsolutePathLike(commonDir) ? win32 : posix).join(commonDir, 'refs')
}

<<<<<<< HEAD
/** Read user opt-outs; Topo's per-command maintenance suppression never appears in persisted config. */
export function isGitAutoMaintenanceDisabled(configOutput: string): boolean {
  return configOutput
    .split('\n')
    .some(
      (line) =>
        /^\s*maintenance\.auto\s+(?:false|no|off|0)?\s*$/i.test(line) ||
        /^\s*gc\.auto\s+[+-]?0+(?:[kmg])?\s*$/i.test(line)
    )
}

=======
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
/** Choose path syntax after WSL-to-UNC conversion; choosing before it would derive . instead. */
function gitCommonDirForMainProcess(commonDir: string, wslDistro: string | undefined): string {
  const refs = refsDirectoryForMainProcess(commonDir, wslDistro)
  return (isWindowsAbsolutePathLike(refs) ? win32 : posix).dirname(refs)
}

export type LocalRepoRefMaintenanceTargetArgs = {
  /** `${runtimeKey}::${gitCommonDir}` -- already scoped to the execution host. */
  readonly key: string
  readonly repoPath: string
  readonly wslDistro?: string
}

/** Retain an idle opportunity after a write; check the kill switch before arming timers. */
export function armLocalRepoRefMaintenance(args: LocalRepoRefMaintenanceTargetArgs): void {
  if (isDisabled()) {
    return
  }
  getLocalRepoRefMaintenance().arm(createLocalRepoRefMaintenanceTarget(args))
}

export function createLocalRepoRefMaintenanceTarget(
  args: LocalRepoRefMaintenanceTargetArgs
): RepoRefMaintenanceTarget {
  // Match command routing priority: native UNC cwd > explicit hint > project runtime router.
  const effectiveWslDistro =
    wslDistroForCommand(args.repoPath, args.wslDistro) ??
    localGitRuntimeDistro(args.repoPath) ??
    undefined
  // Re-evaluate mapped WSL drives at execution time (background drive checks can finish during the quiet period).
  const resolveWslAccessDistro = (): string | undefined =>
    wslDistroForPath(args.repoPath) ?? effectiveWslDistro
  const gitOptions = effectiveWslDistro ? { wslDistro: effectiveWslDistro } : {}
  // Reuse the required pre-pack probe instead of spending another rev-parse.
  let commonDir: string | undefined
  const resolveCommonDir = async (signal?: AbortSignal): Promise<string | undefined> => {
    commonDir ??= await readRepoCommonDirFromGit(args.repoPath, {
      ...gitOptions,
      ...(signal ? { signal } : {})
    })
    return commonDir
  }
  const runRepack = async (
    signal: AbortSignal,
    span: Parameters<NonNullable<RepoRefMaintenanceTarget['repackPacks']>>[1],
    canWrite: () => boolean,
    severeOnly: boolean
  ) => {
    if (!(await isMappedDriveClassificationVerified(args.repoPath))) {
      return 'deferred' as const
    }
    await assertWslUncPathRunning(args.repoPath, effectiveWslDistro)
    // Gate on the shared common dir so small stores skip every repack Git probe; errors fall through to report.
    const resolved = await resolveCommonDir(signal)
    if (
      resolved &&
      (await isPackStoreBelowThreshold(
        gitCommonDirForMainProcess(resolved, effectiveWslDistro),
        PACK_REPACK_THRESHOLD,
        signal
      ).catch(() => false))
    ) {
      span.setAttribute('git.pack_repack_outcome', 'below_threshold')
      return 'below_threshold' as const
    }
    const liveWslDistro = resolveWslAccessDistro()
    return repackRepoPacks({
      repoPath: args.repoPath,
      ...(liveWslDistro ? { wslDistro: liveWslDistro } : {}),
      signal,
      span,
      canWrite,
      ...(severeOnly ? { severeOnly: true } : {}),
      onActiveWriter: (termination) => {
        const trackedTermination = termination.finally(() => {
          if (activePackRepackTermination === trackedTermination) {
            activePackRepackTermination = null
          }
        })
        activePackRepackTermination = trackedTermination
      }
    })
  }
  return {
    key: args.key,
    isBusy: () => repoBusyProbes.get(args.key)?.() ?? false,
    isAgentBusy: () => repoAgentBusyProbe?.(args.repoPath, args.key) ?? false,
    async resolveRefsDirectory(signal: AbortSignal) {
      const resolved = await resolveCommonDir(signal)
      return resolved ? refsDirectoryForMainProcess(resolved, effectiveWslDistro) : undefined
    },
    async isOptedOut(signal: AbortSignal) {
      // E9: require a fresh, successful drive classification before checking stopped-distro refusal or running Git.
      if (!(await isMappedDriveClassificationVerified(args.repoPath))) {
        throw new Error('Mapped drive classification is not verified')
      }
      await assertWslUncPathRunning(args.repoPath, effectiveWslDistro)
      try {
        const { stdout } = await gitExecFileAsync(
          ['config', '--get-regexp', '-z', '^(maintenance\\.auto|gc\\.auto)$'],
          {
            cwd: args.repoPath,
            ...gitOptions,
            env: withoutLegacyGitConfigEnv(),
            admissionTier: 'background',
            signal
          }
        )
        return isGitAutoMaintenanceDisabled(stdout)
      } catch (error) {
        if (isUnsetGitConfigError(error)) {
          return false
        }
        // A failed probe blocks writers and retries without claiming a user opt-out.
        throw error
      }
    },
    async maintainPackIndex(signal, span, canWrite, forceRepair) {
      const resolved = await resolveCommonDir(signal)
      if (resolved) {
        return maintainRepoPackIndex({
          repoPath: args.repoPath,
          commonDir: gitCommonDirForMainProcess(resolved, effectiveWslDistro),
          ...gitOptions,
          signal,
          span,
          canWrite,
          ...(forceRepair ? { forceRepair: true } : {})
        })
      }
      return 'failed'
    },
    repackPacks: (signal, span, canWrite) => runRepack(signal, span, canWrite, false),
    repackSeverePacks: (signal, span, canWrite) => runRepack(signal, span, canWrite, true),
    async packRefs(
      lock: PackedRefsLockReporter,
      admissionSignal?: AbortSignal,
      canStart?: () => boolean
    ) {
      const resolved = await resolveCommonDir()
      const owner = resolved
        ? new PackRefsLockOwnership(gitCommonDirForMainProcess(resolved, effectiveWslDistro))
        : null
      const claim = owner ? await owner.claim() : { ok: true as const }
      if (!claim.ok) {
        throw new RefMaintenanceRepoLocked(claim.reason)
      }
      // Cancel admission only: killing a running pack can strand persistent per-ref locks.
      const watch = owner?.watchLock((held) => lock.setHeld(held))
      let termination: Promise<void> | undefined
      try {
        await gitExecFileAsync([...PACK_REFS_ARGS], {
          cwd: args.repoPath,
          ...gitOptions,
          admissionTier: 'background',
          timeout: PACK_REFS_TIMEOUT_MS,
          admissionSignal,
          canStart,
          ...(process.platform === 'win32'
            ? {
                observeChildTermination: (ended: Promise<void>) => {
                  termination = ended
                }
              }
            : {})
        })
      } finally {
        if (termination) {
          await termination
        }
        watch?.stop()
        lock.setHeld(false)
        await owner?.release()
      }
    }
  }
}
