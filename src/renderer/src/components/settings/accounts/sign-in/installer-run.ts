import { translate } from '@/i18n/i18n'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { readAgentInstallerProgress } from '@/components/native-chat/host-access/native-chat-host-command-terminal'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { onTerminalCommandFinished } from '@/lib/terminal/output/terminal-command-finished-event'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import { agentSessionInstallCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { brandEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'

const LOOK_AGAIN_MS = 3_000

/** One press on Install: its terminal tab holds the command, and the box only shows that tab. */
export type InstallerRun = {
  tabId: string
  worktreeId: string
  /** Calls once the command has ended, whatever its result; returns the unsubscribe. */
  onEnded: (ended: () => void) => () => void
  /** Closes the terminal, which stops an installer that is still running. */
  close: () => void
}

let runs = 0

/** Runs the maker's installer on this computer. */
export function startInstaller(agent: HostAccountSignInProvider): InstallerRun {
  const startedAt = Date.now()
  const worktreeId = brandEphemeralSetupTerminalWorktreeId(`account-${agent}-${(runs += 1)}`, null)
  const command = agentSessionInstallCommand(agent, isWindowsUserAgent() ? 'win32' : 'linux')
  const { id: tabId } = appStoreActions.createTab(worktreeId, undefined, undefined, {
    activate: false,
    recordInteraction: false,
    forceHostRuntime: true,
    // Codex's installer ends by asking whether to start Codex, and would wait there.
    pendingStartup: { command: command ?? '', env: { CODEX_NON_INTERACTIVE: '1' } }
  })
  appStoreActions.setActiveTabForWorktree(worktreeId, tabId)
  const title = translate('accounts.directory.installerTerminal', '{{agent}} CLI', {
    agent: getAgentLabel(agent)
  })
  appStoreActions.setTabCustomTitle(tabId, title, { recordInteraction: false })
  return {
    tabId,
    worktreeId,
    onEnded: (ended) => {
      const stopListening = onTerminalCommandFinished((detail) => {
        if (detail.worktreeId === worktreeId) {
          ended()
        }
      })
      // Some shells don't report a finished command, and nothing reports it while the box is hidden.
      const stopLooking = installWindowVisibilityInterval({
        run: () =>
          void readAgentInstallerProgress(worktreeId, { tabId, createdAt: startedAt }, agent).then(
            (progress) => progress === 'ended' && ended()
          ),
        intervalMs: LOOK_AGAIN_MS
      })
      return () => {
        stopListening()
        stopLooking()
      }
    },
    close: () => {
      if (useAppStore.getState().tabsByWorktree[worktreeId]) {
        appStoreActions.closeTab(tabId, { recordInteraction: false, reason: 'cleanup' })
      }
    }
  }
}
