import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  trustedCodexResumeHomes,
  type CodexSessionResumePreparation
} from './codex-session-resume-home'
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
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import {
  CODEX_WINDOWS_RESTART_REFUSED,
  proveWindowsCodexRestartRollout
} from './codex-windows-restart-rollout'

export function createCodexSessionResumeLaunchPreparation(deps: {
  getRuntimeHome: () => CodexRuntimeHomeService | null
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

  async function prepareCodexSessionResumeForLaunch(args: {
    providerSession: AgentProviderSessionMetadata
    target: CodexAccountSelectionTarget
    launchEnv?: NodeJS.ProcessEnv
    useSelectedAccount?: boolean
    proveSharedWindowsRestart?: true
  }): Promise<CodexSessionResumePreparation | null> {
    const runtimeHome = deps.getRuntimeHome()
    const settings = deps.getSettings()
    if (args.target.runtime === 'wsl' || !runtimeHome || !settings) {
      return null
    }
    const systemHomePath = getSystemCodexHomePath()
    const trustedHomes = trustedCodexResumeHomes(runtimeHome, systemHomePath)
    if (args.proveSharedWindowsRestart) {
      if (process.platform !== 'win32' || !isCodexHistorySharedAcrossAccounts(settings)) {
        throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
      }
      const accountId = normalizeCodexRuntimeSelection(settings).host
      const selectedHome = () =>
        accountId === null ? systemHomePath : runtimeHome.getSelectedHostAccountCodexHomePath()
      const targetHome = selectedHome()
      if (targetHome === null) {
        throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
      }
      const prove = () =>
        proveWindowsCodexRestartRollout({
          sessionId: args.providerSession.id,
          transcriptPath: args.providerSession.transcriptPath,
          trustedHomes,
          targetHome
        })
      const rollout = await prove()
      if (!rollout) {
        throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
      }
      const selectionIsCurrent = () => {
        const currentSettings = deps.getSettings()
        return (
          currentSettings &&
          isCodexHistorySharedAcrossAccounts(currentSettings) &&
          normalizeCodexRuntimeSelection(currentSettings).host === accountId &&
          selectedHome() === targetHome
        )
      }
      if (!selectionIsCurrent()) {
        throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
      }
      const recheck = async () => {
        const current = await prove()
        if (
          current?.identity !== rollout.identity ||
          current.path !== rollout.path ||
          !selectionIsCurrent()
        ) {
          throw new Error(CODEX_WINDOWS_RESTART_REFUSED)
        }
      }
      return {
        outcome: 'resume',
        codexHomePath: targetHome,
        windowsRestart: {
          preparePinnedHome: async () => {
            await recheck()
            await prepareCodexPinnedLaunchHome(targetHome, systemHomePath)
          },
          recheck
        }
      }
    }
    // Refuse unreadable selections before provenance matching can choose another account.
    const selectedAccountCodexHome = runtimeHome.resolveSelectedHostAccountCodexHomePathForResume()
    await settleLegacySessionCopyBeforeResume(
      args.providerSession.transcriptPath,
      resolveOrcaManagedCodexHomePath()
    )
    const preparation = await prepareCodexSessionResume({
      sessionId: args.providerSession.id,
      transcriptPath: args.providerSession.transcriptPath,
      trustedCodexHomes: trustedHomes,
      getSelectedAccountCodexHome: () => selectedAccountCodexHome,
      systemCodexHomePath: systemHomePath,
      sharedRuntimeCodexHomePath: getOrcaManagedCodexHomePath(),
      resolveVerifiedResumeHome: async (sessionSource) => {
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
              targetHome: selectedAccountCodexHome ?? systemHomePath,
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
          reconcileSharedRuntimeAuth:
            normalizeRuntimePathForComparison(preparation.codexHomePath) ===
            normalizeRuntimePathForComparison(getOrcaManagedCodexHomePath())
        }
      : preparation
  }

  return { prepareCodexSessionResumeForLaunch, prepareCodexPinnedLaunchHome }
}
