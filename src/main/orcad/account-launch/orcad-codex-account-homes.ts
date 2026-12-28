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
  captureCodexHookLaunch,
  reconcileCodexHooksForLaunch
} from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { reconcileCodexAccountHomeHook } from '../../codex/hooks/reconciliation/codex-account-home-hook'
import { stopCodexStateDbBackfillRecoveries } from '../../codex/history/index/codex-state-db-backfill-recovery'
import { launchAccountFencedError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { GetSelectedCodexHomePath } from '../../pty/host-env/types'
import { isWslHostOrcadProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { BackendServiceCleanup } from '../../backend/service-composition'

/** Keep host status hooks and session discovery in client-selected managed CODEX_HOME paths. */
export function orcadCodexAccountHomes(
  getSettings: () => GlobalSettings,
  registerCleanup: (cleanup: BackendServiceCleanup) => void
) {
  registerCleanup(() => stopCodexStateDbBackfillRecoveries())
  const terminalLaunchHome =
    (prepareHost?: GetSelectedCodexHomePath): GetSelectedCodexHomePath =>
    async (target, launchEnv, context) => {
      const isCurrent =
        context?.launchesCodex && !context.reusePreparedLaunch
          ? captureCodexHookLaunch(target?.runtime === 'wsl')
          : undefined
      const enabled = () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex')
      const allowedAtLaunch = isCurrent && enabled()
      // Wire-supplied CODEX_HOME must be managed; user-owned homes are not ours to edit.
      const home = await resolveGuestCodexAccountHomeAsync(launchEnv?.CODEX_HOME)
      if (!home) {
        // The host may select its own managed account. Only WSL has no host selection.
        if (prepareHost) {
          const superseded = isCurrent && (!isCurrent() || (!allowedAtLaunch && enabled()))
          return prepareHost(
            target,
            launchEnv,
            superseded ? { ...context, launchesCodex: false } : context
          )
        }
        if (allowedAtLaunch && isCurrent?.() && !launchEnv?.CODEX_HOME) {
          await reconcileCodexHooksForLaunch()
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
          normalizeRuntimePathForComparison(rechecked) !==
            normalizeRuntimePathForComparison(home) ||
          !codexAuthIdentityCurrent(home, authEpochBefore)
        ) {
          throw launchAccountFencedError()
        }
      }
      if (!isCurrent?.() || (!allowedAtLaunch && enabled())) {
        return home
      }
      const isEnabled = () => isCurrent() && enabled()
      // COMPAT(wsl-bridge): the bridge's panes share these homes, so off skips until the bridge is removed.
      if (isEnabled() || !isWslHostOrcadProcess()) {
        await reconcileCodexAccountHomeHook(home, isEnabled, true)
      }
      return home
    }
  return {
    selectLaunchHome: terminalLaunchHome(),
    terminalLaunchHome,
    /** Read selected homes without hook reconciliation for record-less catalogs. */
    readLaunchHome: (launchEnv?: NodeJS.ProcessEnv): string | null | Promise<string | null> =>
      resolveGuestCodexAccountHomeNonBlocking(launchEnv?.CODEX_HOME),
    listSessionHomes: (): readonly string[] => listGuestCodexAccountHomes()
  }
}
