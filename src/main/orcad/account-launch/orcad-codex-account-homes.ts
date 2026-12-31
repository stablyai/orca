import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  listGuestCodexAccountHomes,
  resolveGuestCodexAccountHomeAsync,
  resolveGuestCodexAccountHomeNonBlocking
} from '../../codex-accounts/managed-homes/guest-codex-account-homes'
import {
  codexAuthIdentityCurrent,
  codexReplayAuthEpochForHome
} from '../../codex/structured/launch/codex-auth-epoch'
import {
  isCodexGlobalInstructionsOverrideRequired,
  syncAndVerifyCodexGlobalInstructionsOverrideForLaunch,
  verifyCodexGlobalInstructionsOverrideForLaunch
} from '../../codex/configuration/homes/codex-global-instructions-override'
import { reconcileCodexAccountHomeHook } from '../../codex/hooks/reconciliation/codex-account-home-hook'
import { stopCodexStateDbBackfillRecoveries } from '../../codex/history/index/codex-state-db-backfill-recovery'
import { launchAccountFencedError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { GetSelectedCodexHomePath } from '../../pty/host-env/types'
import { isWslHostOrcadProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { BackendServiceCleanup } from '../../backend/service-composition'

/** Keep host status hooks and session discovery in client-selected managed CODEX_HOME paths. */
export function orcadCodexAccountHomes(
  getSettings: () => GlobalSettings,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  isWslHost: () => boolean = isWslHostOrcadProcess
) {
  registerCleanup(() => stopCodexStateDbBackfillRecoveries())
  const selectLaunchHome: GetSelectedCodexHomePath = async (_target, launchEnv, context) => {
    // Wire-supplied CODEX_HOME must be managed; user-owned homes are not ours to edit.
    const home = await resolveGuestCodexAccountHomeAsync(launchEnv?.CODEX_HOME)
    if (!home) {
      if (
        isWslHost() &&
        context?.launchesCodex !== false &&
        isCodexGlobalInstructionsOverrideRequired(getSettings())
      ) {
        await verifyCodexGlobalInstructionsOverrideForLaunch({ managedHomePath: null })
      }
      return null
    }
    if (context?.assertHome) {
      const authEpochBefore = codexReplayAuthEpochForHome(home)
      if (!codexAuthIdentityCurrent(home, authEpochBefore)) {
        throw launchAccountFencedError()
      }
      await context.assertHome(home)
      const rechecked = await resolveGuestCodexAccountHomeAsync(launchEnv?.CODEX_HOME)
      if (
        !rechecked ||
        normalizeRuntimePathForComparison(rechecked) !== normalizeRuntimePathForComparison(home) ||
        !codexAuthIdentityCurrent(home, authEpochBefore)
      ) {
        throw launchAccountFencedError()
      }
    }
    if (context?.launchesCodex !== false) {
      await syncAndVerifyCodexGlobalInstructionsOverrideForLaunch({
        managedHomePath: home,
        requireCurrent: isCodexGlobalInstructionsOverrideRequired(getSettings())
      })
    }
    if (context?.reusePreparedLaunch) {
      return home
    }
    const isEnabled = () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex')
    // COMPAT(wsl-bridge): the bridge's panes share these homes, so off skips until the bridge is removed.
    if (isEnabled() || !isWslHost()) {
      await reconcileCodexAccountHomeHook(home, isEnabled, context?.launchesCodex === true)
    }
    return home
  }
  return {
    selectLaunchHome,
    /** Read selected homes without hook reconciliation for record-less catalogs. */
    readLaunchHome: (launchEnv?: NodeJS.ProcessEnv): string | null | Promise<string | null> =>
      resolveGuestCodexAccountHomeNonBlocking(launchEnv?.CODEX_HOME),
    listSessionHomes: (): readonly string[] => listGuestCodexAccountHomes()
  }
}
