import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import { withClaudeProfileTerminalEnv } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { getSelectedClaudeAccountIdForTarget } from '../../claude-accounts/selection/runtime-selection'
import { getSelectedCodexAccountIdForTarget } from '../../codex-accounts/account-management/runtime-selection'
import type { Store } from '../../persistence/loading-store/store'
import { assertWslUncPathRunning } from '../../wsl/filesystem/wsl-unc-access-gate'
import { installWslOrcadAccountEnvDependencies } from '../../wsl/orcad/wsl-orcad-account-env'
import {
  oncePerDistro,
  WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL,
  type WslOrcadAccountNotAppliedEvent
} from '../../../shared/remote-runtime/wsl-hosts/wsl-orcad-account-notice'
import type { ClaudeRuntimeAuthService } from '../../claude-accounts/runtime-auth-service'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'

function broadcastAccountNotApplied(distro: string): void {
  const event: WslOrcadAccountNotAppliedEvent = { distro }
  broadcastToAllWindows(WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL, event)
}

export function installWslOrcadAccountShim(
  store: Pick<Store, 'getSettings'>,
  accounts: {
    claudeRuntimeAuth: Pick<ClaudeRuntimeAuthService, 'prepareForClaudeLaunch'> | null
    codexRuntimeHome: Pick<CodexRuntimeHomeService, 'prepareForCodexLaunchAsync'> | null
  }
): void {
  installWslOrcadAccountEnvDependencies({
    prepareClaudeLaunch: (target, purpose) => {
      const auth = accounts.claudeRuntimeAuth
      if (!auth) {
        throw new Error('Claude account service is not initialized')
      }
      return auth.prepareForClaudeLaunch(target, purpose)
    },
    claudeTerminalEnv: (target) => withClaudeProfileTerminalEnv({}, target),
    prepareCodexHome: async (target, purpose, options) => {
      const runtimeHome = accounts.codexRuntimeHome
      if (!runtimeHome || !getSelectedCodexAccountIdForTarget(store.getSettings(), target)) {
        return null
      }
      const launchesCodex = options?.launchesCodex === true
      // Do not install desktop relay hooks: WSL agent status belongs to that host's orcad.
      return runtimeHome.prepareForCodexLaunchAsync(
        target,
        undefined,
        purpose === 'push'
          ? {
              launchesCodex,
              requireRunning: () => assertWslUncPathRunning('', target.wslDistro, { fresh: true })
            }
          : { launchesCodex }
      )
    },
    managedAccountSelected: (target) => {
      const settings = store.getSettings()
      return Boolean(
        getSelectedClaudeAccountIdForTarget(settings, target) ||
        getSelectedCodexAccountIdForTarget(settings, target)
      )
    },
    accountNotApplied: oncePerDistro(broadcastAccountNotApplied)
  })
}
