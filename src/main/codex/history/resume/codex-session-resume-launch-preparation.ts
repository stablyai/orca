import { trustedCodexResumeHomes } from './codex-session-resume-home'
import { prepareCodexSessionResume } from './codex-session-resume-preparation'
import {
  prepareCodexAccountRestartResume,
  prepareLegacySharedCodexSessionResume,
  settleLegacySessionCopyBeforeResume
} from './codex-legacy-session-resume'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { codexHookService } from '../../hooks/installation/hook-service'
import { reconcileCodexHooksForLaunch } from '../../hooks/reconciliation/codex-hook-reconcile'
import { ensureCodexDaemonSocketGuard } from '../../configuration/settings/codex-config-mirror'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { PrepareCodexSessionResume } from '../../../ipc/pty/host-env/types'
import { startCodexThreadLockProbe, WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import { join } from 'node:path'
import { mkdir, realpath } from 'node:fs/promises'
import { CODEX_WINDOWS_RESTART_UNAVAILABLE } from '../../../ipc/pty/host-env/codex-resume'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { threadIdsOf } from '../bridges/codex-legacy-session-copy-writer-locks'

async function resolveWriterLockDirs(homes: string[], create: boolean) {
  const dirs = new Map<string, string>()
  for (const home of new Set(homes)) {
    const locks = join(home, WRITER_LOCKS)
    if (create) {
      await mkdir(locks, { recursive: true })
    }
    const physical = await realpath(locks)
    dirs.set(normalizeRuntimePathForComparison(physical), physical)
  }
  return [...dirs.values()]
}

async function probeWindowsCodexThreadWriter(
  dirs: string[],
  threadIds: string[],
  mode: 'check' | 'wait'
) {
  try {
    return (
      await startCodexThreadLockProbe(dirs, false, [], undefined, threadIds, {
        windowsWriterProbe: mode
      })
    )?.answer
  } catch {
    return undefined
  }
}

export function createCodexSessionResumeLaunchPreparation(deps: {
  getRuntimeHome: () => Pick<
    CodexRuntimeHomeService,
    | 'getHostCodexHomePathsForSessionDiscovery'
    | 'getRetainedHostCodexHookHomePaths'
    | 'isHostSystemDefaultRealHomeSelected'
    | 'prepareAccountHistoryForPinnedHome'
    | 'resolveSelectedHostAccountCodexHomePathForResume'
  > | null
  getSettings: () => GlobalSettings | undefined
}) {
  // Pinned homes bypass the selected-account preparation done by pane spawn.
  async function prepareCodexPinnedLaunchHome(
    home: string,
    systemHomePath: string = getSystemCodexHomePath()
  ): Promise<void> {
    const isSystemHome =
      normalizeRuntimePathForComparison(home) === normalizeRuntimePathForComparison(systemHomePath)
    const isHooksEnabled = (): boolean =>
      isAgentStatusHooksEnabledForAgent(deps.getSettings(), 'codex')
    try {
      if (isSystemHome) {
        await reconcileCodexHooksForLaunch()
      } else if (isHooksEnabled()) {
        await codexHookService.installForLaunchPrep(home, true, isHooksEnabled)
      } else {
        await codexHookService.refreshRuntimeUserHooksForLaunchPrep(home)
      }
    } catch (error) {
      // Hook repair must not prevent launch in the verified home.
      console.warn('[codex-hook-service] failed to prepare automatic resume home:', error)
    }
    if (!isSystemHome) {
      await deps.getRuntimeHome()?.prepareAccountHistoryForPinnedHome(home)
      // Hook repair may skip or fail before its config mirror applies the guard.
      ensureCodexDaemonSocketGuard(home)
    }
  }

  const prepareCodexSessionResumeForLaunch: PrepareCodexSessionResume = async (args) => {
    const runtimeHome = deps.getRuntimeHome()
    if (args.target.runtime === 'wsl' || !runtimeHome || !deps.getSettings()) {
      return null
    }
    const systemHomePath = getSystemCodexHomePath()
    const trustedHomes = trustedCodexResumeHomes(runtimeHome, systemHomePath)
    // Refuse unreadable selections before provenance matching can choose another account.
    const selectedAccountCodexHome = runtimeHome.resolveSelectedHostAccountCodexHomePathForResume()
    const targetHome = selectedAccountCodexHome ?? systemHomePath
    if (!args.accessCheckOnly) {
      await settleLegacySessionCopyBeforeResume(
        args.providerSession.transcriptPath,
        resolveOrcaManagedCodexHomePath()
      )
    }
    let keptOldAccount = false
    let accessCheckHomes: string[] | undefined
    const preparation = await prepareCodexSessionResume({
      sessionId: args.providerSession.id,
      transcriptPath: args.providerSession.transcriptPath,
      trustedCodexHomes: trustedHomes,
      getSelectedAccountCodexHome: () => selectedAccountCodexHome,
      systemCodexHomePath: systemHomePath,
      sharedRuntimeCodexHomePath: getOrcaManagedCodexHomePath(),
      resolveVerifiedResumeHome: async (sessionSource) => {
        if (args.accessCheckOnly) {
          const home = args.useSelectedAccount ? targetHome : sessionSource.homePath
          accessCheckHomes = [home]
          if (
            !args.useSelectedAccount &&
            runtimeHome.isHostSystemDefaultRealHomeSelected() &&
            normalizeRuntimePathForComparison(sessionSource.homePath) ===
              normalizeRuntimePathForComparison(resolveOrcaManagedCodexHomePath())
          ) {
            accessCheckHomes.push(systemHomePath)
          }
          return home
        }
        if (args.accountRestart) {
          const { ptyId, homeRoute, stop } = args.accountRestart
          const rollout = parseCodexRolloutThreadId(sessionSource.transcriptPath)
          if (rollout?.threadId !== args.providerSession.id.toLowerCase()) {
            throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
          }
          const originalHomes =
            homeRoute === 'real-home'
              ? [systemHomePath]
              : homeRoute
                ? runtimeHome.getRetainedHostCodexHookHomePaths([ptyId])
                : [sessionSource.homePath]
          const oldHome = originalHomes[0] ?? sessionSource.homePath
          const threadIds = threadIdsOf(sessionSource.transcriptPath)
          const originalDirs = await resolveWriterLockDirs(originalHomes, false).catch(() => [])
          // A missing lock alone cannot distinguish an exited writer from a client without locks,
          // except on a fallback PTY whose prior stop already proved writer locks are active.
          const preStopAnswer =
            originalDirs.length === 0
              ? undefined
              : await probeWindowsCodexThreadWriter(originalDirs, threadIds, 'check')
          if (
            preStopAnswer !== 'held' &&
            !(args.accountRestart.allowIdlePreStopCheck && preStopAnswer === 'idle')
          ) {
            throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
          }
          const destinationHomes = [sessionSource.homePath, targetHome]
          if (!(await resolveWriterLockDirs(destinationHomes, true).catch(() => null))) {
            throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
          }
          await stop([targetHome, oldHome, sessionSource.homePath])
          // The existing probe watchdog bounds the wait after the PTY stop.
          const writerDirs = await resolveWriterLockDirs(
            [...originalHomes, ...destinationHomes],
            false
          ).catch(() => [])
          if (
            writerDirs.length === 0 ||
            (await probeWindowsCodexThreadWriter(writerDirs, threadIds, 'wait')) !== 'idle'
          ) {
            // The old PTY is already stopped: resume in its original account home instead of stranding the pane.
            keptOldAccount = true
            await prepareCodexPinnedLaunchHome(oldHome, systemHomePath)
            return oldHome
          }
        }
        let migrated = { useRealCodexHome: false }
        try {
          migrated = await prepareLegacySharedCodexSessionResume(
            {
              agent: 'codex',
              executionHostId: 'local',
              filePath: sessionSource.transcriptPath,
              codexHome: sessionSource.homePath
            },
            {
              isHostSystemDefaultRealHomeSelected: () =>
                runtimeHome.isHostSystemDefaultRealHomeSelected(),
              systemCodexHomePath: systemHomePath,
              leaveSwapToAccountRestart: args.useSelectedAccount === true
            }
          )
        } catch (error) {
          // A credential-read refusal must never fall back to the old account.
          if (error instanceof ManagedCodexHomeTemporarilyUnavailableError) {
            throw error
          }
          // Failed migration can still resume from the verified origin home.
          console.warn(
            '[codex-session-resume] Legacy rollout migration failed; using origin home:',
            error
          )
        }
        const resumeHome = args.useSelectedAccount
          ? await prepareCodexAccountRestartResume({
              sourceHome: sessionSource.homePath,
              transcriptPath: sessionSource.transcriptPath,
              targetHome,
              systemCodexHomePath: systemHomePath
            })
          : migrated.useRealCodexHome
            ? systemHomePath
            : sessionSource.homePath
        await prepareCodexPinnedLaunchHome(resumeHome, systemHomePath)
        return resumeHome
      }
    })
    return preparation.outcome === 'resume'
      ? {
          ...preparation,
          ...(accessCheckHomes && { accessCheckHomes }),
          ...(keptOldAccount ? { windowsRestartKeptOldAccount: true } : {}),
          reconcileSharedRuntimeAuth:
            normalizeRuntimePathForComparison(preparation.codexHomePath) ===
            normalizeRuntimePathForComparison(getOrcaManagedCodexHomePath())
        }
      : preparation
  }

  return { prepareCodexSessionResumeForLaunch, prepareCodexPinnedLaunchHome }
}
