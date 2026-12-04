import { BrowserWindow } from 'electron'
import { withClaudeProfileTerminalEnv } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { getSelectedClaudeAccountIdForTarget } from '../../claude-accounts/selection/runtime-selection'
import { getSelectedCodexAccountIdForTarget } from '../../codex-accounts/account-management/runtime-selection'
import type { Store } from '../../persistence/loading-store/store'
import { installWslOrcadAccountEnvDependencies } from '../../wsl/orcad/wsl-orcad-account-env'
import { isWslUserActFor } from '../../wsl/discovery/wsl-user-act-scope'
import { isCodexHistorySharedAcrossAccounts } from '../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { assertPrivateWslCodexHistoryForRestore } from '../../codex/history/shared-store/wsl-private-codex-history'
import {
  WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL,
  type WslOrcadAccountNotAppliedEvent
} from '../../../shared/remote-runtime/wsl-hosts/wsl-orcad-account-notice'
import { mainProcessState as state } from '../main-process-state'

/** Calls `send` once per distro (case-insensitive) for the life of this process. */
export function oncePerDistro(send: (distro: string) => void): (distro: string) => void {
  const sent = new Set<string>()
  return (distro) => {
    const key = distro.trim().toLowerCase()
    if (sent.has(key)) {
      return
    }
    sent.add(key)
    send(distro)
  }
}

function broadcastAccountNotApplied(distro: string): void {
  const event: WslOrcadAccountNotAppliedEvent = { distro }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL, event)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}

export function installWslOrcadAccountShim(store: Pick<Store, 'getSettings'>): void {
  installWslOrcadAccountEnvDependencies({
    assertPassiveCodexHistory: (target) =>
      assertPrivateWslCodexHistoryForRestore(store.getSettings(), target),
    privateCodexHistorySelected: (target) => {
      const settings = store.getSettings()
      return (
        !isCodexHistorySharedAcrossAccounts(settings) &&
        Boolean(getSelectedCodexAccountIdForTarget(settings, target))
      )
    },
    prepareClaudeLaunch: (target) => {
      const auth = state.core.claudeRuntimeAuth
      if (!auth) {
        throw new Error('Claude account service is not initialized')
      }
      return auth.prepareForClaudeLaunch(target)
    },
    claudeTerminalEnv: (target) => withClaudeProfileTerminalEnv({}, target),
    prepareCodexHome: async (target) => {
      const runtimeHome = state.core.codexRuntimeHome
      const selected = getSelectedCodexAccountIdForTarget(store.getSettings(), target)
      if (!runtimeHome || (!selected && !isWslUserActFor(target.wslDistro))) {
        return null
      }
      // Do not install desktop relay hooks: WSL agent status belongs to that host's orcad.
      const home = await runtimeHome.prepareForCodexLaunchAsync(target)
      return selected ? home : null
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
