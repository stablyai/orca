import { trustedCodexResumeHomes } from './codex-session-resume-home'
import { prepareCodexPinnedLaunchHome as prepareCodexPinnedLaunchHomeWithDeps } from './codex-pinned-launch-home-preparation'
import { prepareCodexSessionResume } from './codex-session-resume-preparation'
import {
  prepareCodexAccountRestartResume,
  prepareLegacySharedCodexSessionResume,
  settleLegacySessionCopyBeforeResume
} from './codex-legacy-session-resume'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { ensureCodexDaemonSocketGuard } from '../../configuration/settings/codex-config-mirror'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE } from '../../../ipc/pty/host-env/codex-home'
import type { PrepareCodexSessionResume } from '../../../ipc/pty/host-env/types'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import {
  WindowsWriterHold,
  holdIdleWindowsWriterExclusion,
  requireSharedWindowsWriterLockDirs,
  probeWindowsCodexThreadWriter,
  resolveWriterLockDirs
} from './windows-codex-restart-writer-locks'
import { CODEX_WINDOWS_RESTART_UNAVAILABLE } from '../../../ipc/pty/host-env/codex-resume'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { threadIdsOf } from '../bridges/codex-legacy-session-copy-writer-locks'
import {
  assertCodexAutomaticResumeOwnerEligible,
  assertCrossHomeSharingAllowed,
  isCodexHostHomeBlocked,
  resolveEligibleSelectedCodexTarget,
  type CodexResumeBlockedSelectionInput
} from './codex-resume-account-eligibility'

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
  getRateLimits?: () => Pick<RateLimitService, 'cachedAccountUsage'> | null | undefined
  advanceBlockedSelection?: (input: CodexResumeBlockedSelectionInput) => Promise<boolean>
  now?: () => number
}) {
  function prepareCodexPinnedLaunchHome(
    home: string,
    systemHomePath: string = getSystemCodexHomePath()
  ): Promise<void> {
    return prepareCodexPinnedLaunchHomeWithDeps(
      { ...deps, ensureSocketGuard: ensureCodexDaemonSocketGuard },
      home,
      systemHomePath
    )
  }
  const prepareCodexSessionResumeForLaunch: PrepareCodexSessionResume = async (args) => {
    const runtimeHome = deps.getRuntimeHome()
    const initialSettings = deps.getSettings()
    if (args.target.runtime === 'wsl' || !runtimeHome || !initialSettings) {
      return null
    }
    const systemHomePath = getSystemCodexHomePath()
    const trustedHomes = trustedCodexResumeHomes(runtimeHome, systemHomePath)
    const automaticSwitching = initialSettings.automaticAccountSwitching === true
    const sharingEnabled = isCodexHistorySharedAcrossAccounts(initialSettings)
    const preserveSourceHome = args.useSelectedAccount === false
    const effectiveUseSelectedAccount =
      args.useSelectedAccount === true
        ? sharingEnabled
        : !preserveSourceHome && automaticSwitching && sharingEnabled
    // Refuse unreadable selections before provenance matching can choose another account.
    let selectedAccountCodexHome = runtimeHome.resolveSelectedHostAccountCodexHomePathForResume()
    let targetHome = selectedAccountCodexHome ?? systemHomePath
    await settleLegacySessionCopyBeforeResume(
      args.providerSession.transcriptPath,
      resolveOrcaManagedCodexHomePath()
    )
    const observations = () => deps.getRateLimits?.()?.cachedAccountUsage('codex', true)
    const now = () => (deps.now ?? Date.now)()
    const isHomeBlocked = (homePath: string | null): boolean =>
      isCodexHostHomeBlocked(homePath, systemHomePath, deps.getSettings(), observations(), now())
    let keptOldAccount = false
    let expectedSelectedAccountId: string | null | undefined
    let requireEligibleAutomaticAccount = false
    let requireCrossHomeSharing = false
    let targetResolvedForRestart = false
    const writerHold = new WindowsWriterHold()
    const releaseWindowsWriterHold = () => writerHold.release()
    const assertAutomaticOwnerEligible = (launchCodexHomePath: string | null): void =>
      assertCodexAutomaticResumeOwnerEligible({
        launchCodexHomePath,
        systemCodexHomePath: systemHomePath,
        expectedSelectedAccountId: keptOldAccount ? undefined : expectedSelectedAccountId,
        requireSharing: requireCrossHomeSharing,
        settings: deps.getSettings(),
        observations: observations(),
        now: (deps.now ?? Date.now)()
      })
    let preparation: Awaited<ReturnType<typeof prepareCodexSessionResume>>
    try {
      preparation = await prepareCodexSessionResume({
        sessionId: args.providerSession.id,
        transcriptPath: args.providerSession.transcriptPath,
        trustedCodexHomes: trustedHomes,
        getSelectedAccountCodexHome: () => selectedAccountCodexHome,
        systemCodexHomePath: systemHomePath,
        sharedRuntimeCodexHomePath: getOrcaManagedCodexHomePath(),
        resolveVerifiedResumeHome: async (sessionSource) => {
          if (args.accountRestart && effectiveUseSelectedAccount && automaticSwitching) {
            try {
              const resolved = await resolveEligibleSelectedCodexTarget({
                sourceHome: sessionSource.homePath,
                transcriptPath: sessionSource.transcriptPath,
                systemHomePath,
                canAdvance: false,
                getSettings: deps.getSettings,
                resolveSelectedHome: () =>
                  runtimeHome.resolveSelectedHostAccountCodexHomePathForResume(),
                observations,
                now
              })
              ;({ selectedAccountCodexHome, targetHome } = resolved)
              expectedSelectedAccountId = resolved.owner
              requireEligibleAutomaticAccount = true
              targetResolvedForRestart = true
            } catch (error) {
              throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE, { cause: error })
            }
          }
          if (args.accountRestart) {
            if (!targetResolvedForRestart && automaticSwitching && isHomeBlocked(targetHome)) {
              throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
            }
            const { ptyId, homeRoute, stop } = args.accountRestart
            const rollout = parseCodexRolloutThreadId(sessionSource.transcriptPath)
            if (rollout?.threadId !== args.providerSession.id.toLowerCase()) {
              throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
            }
            const retainedHomes = args.accountRestart.originalHomePaths
            const originalHomes =
              homeRoute === 'real-home'
                ? [systemHomePath]
                : retainedHomes?.length
                  ? [...retainedHomes]
                  : homeRoute
                    ? runtimeHome.getRetainedHostCodexHookHomePaths([ptyId])
                    : [sessionSource.homePath]
            const oldHome = originalHomes[0] ?? sessionSource.homePath
            const threadIds = threadIdsOf(sessionSource.transcriptPath)
            const originalDirs = await resolveWriterLockDirs(originalHomes, false).catch(() => [])
            // A missing lock alone cannot distinguish an exited writer from a client without locks,
            // except on a fallback PTY whose prior stop proved locks active or a certified exit.
            const preStopAnswer =
              originalDirs.length === 0
                ? undefined
                : await probeWindowsCodexThreadWriter(originalDirs, threadIds, 'check')
            const acceptedPreStop =
              args.accountRestart.certifiedExited === true
                ? preStopAnswer === 'idle'
                : preStopAnswer === 'held' ||
                  (args.accountRestart.allowIdlePreStopCheck === true && preStopAnswer === 'idle')
            if (!acceptedPreStop) {
              throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
            }
            const writerDirs = await requireSharedWindowsWriterLockDirs({
              originalHomes,
              destinationHomes: [sessionSource.homePath, targetHome],
              beforeStop: stop,
              prepareHistory: (home) => runtimeHome.prepareAccountHistoryForPinnedHome(home),
              failureMessage: CODEX_WINDOWS_RESTART_UNAVAILABLE
            })
            // Keep the shared lock namespace held through rollout prep and the replacement launch.
            writerHold.set(await holdIdleWindowsWriterExclusion(writerDirs, threadIds))
            if (!writerHold.active) {
              if (automaticSwitching) {
                if (isHomeBlocked(oldHome)) {
                  throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
                }
                requireEligibleAutomaticAccount = true
              }
              // The old PTY is already stopped: resume in its eligible original account home instead of stranding the pane.
              keptOldAccount = true
              await prepareCodexPinnedLaunchHome(oldHome, systemHomePath)
              return oldHome
            }
          }
          if (effectiveUseSelectedAccount && automaticSwitching && !targetResolvedForRestart) {
            const resolved = await resolveEligibleSelectedCodexTarget({
              sourceHome: sessionSource.homePath,
              transcriptPath: sessionSource.transcriptPath,
              systemHomePath,
              canAdvance: !args.accountRestart,
              getSettings: deps.getSettings,
              resolveSelectedHome: () =>
                runtimeHome.resolveSelectedHostAccountCodexHomePathForResume(),
              observations,
              advanceBlockedSelection: deps.advanceBlockedSelection,
              now
            })
            ;({ selectedAccountCodexHome, targetHome } = resolved)
            expectedSelectedAccountId = resolved.owner
            requireEligibleAutomaticAccount = true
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
                leaveSwapToAccountRestart: effectiveUseSelectedAccount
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
          if (effectiveUseSelectedAccount) {
            requireCrossHomeSharing = assertCrossHomeSharingAllowed(
              sessionSource.homePath,
              targetHome,
              deps.getSettings()
            )
          }
          const resumeHome = effectiveUseSelectedAccount
            ? await prepareCodexAccountRestartResume({
                sourceHome: sessionSource.homePath,
                transcriptPath: sessionSource.transcriptPath,
                targetHome,
                systemCodexHomePath: systemHomePath,
                requireFreshLegacyCopy: writerHold.active
              })
            : migrated.useRealCodexHome
              ? systemHomePath
              : sessionSource.homePath
          if (!effectiveUseSelectedAccount && automaticSwitching) {
            if (isHomeBlocked(resumeHome)) {
              throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
            }
            requireEligibleAutomaticAccount = true
          }
          await prepareCodexPinnedLaunchHome(resumeHome, systemHomePath)
          if (requireEligibleAutomaticAccount || requireCrossHomeSharing) {
            assertAutomaticOwnerEligible(resumeHome)
          }
          return resumeHome
        }
      })
    } catch (error) {
      await releaseWindowsWriterHold().catch(() => {})
      throw error
    }
    if (preparation.outcome === 'fresh') {
      await releaseWindowsWriterHold().catch(() => {})
      if (
        automaticSwitching &&
        args.useSelectedAccount === true &&
        (preparation.claimedCodexProvenance || !args.providerSession.transcriptPath)
      ) {
        throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      }
      return preparation
    }
    return {
      ...preparation,
      ...(keptOldAccount ? { windowsRestartKeptOldAccount: true } : {}),
      ...(writerHold.active ? { releaseWindowsWriterHold } : {}),
      ...(requireEligibleAutomaticAccount || requireCrossHomeSharing
        ? {
            validateDispatch: (launchCodexHomePath: string | null) => {
              try {
                assertAutomaticOwnerEligible(launchCodexHomePath)
              } catch (error) {
                void releaseWindowsWriterHold().catch(() => {})
                throw error
              }
            }
          }
        : {}),
      reconcileSharedRuntimeAuth:
        normalizeRuntimePathForComparison(preparation.codexHomePath) ===
        normalizeRuntimePathForComparison(getOrcaManagedCodexHomePath())
    }
  }

  return { prepareCodexSessionResumeForLaunch, prepareCodexPinnedLaunchHome }
}
