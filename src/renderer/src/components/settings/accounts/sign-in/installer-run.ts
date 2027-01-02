import { translate } from '@/i18n/i18n'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { onTerminalCommandFinished } from '@/lib/terminal/output/terminal-command-finished-event'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import { agentSessionInstallCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { agentInstallerProgress } from '#shared/terminal/pty/lifecycle/agent-installer-progress'
import { isClientOnlyUnverifiableInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { brandEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'

const LOOK_AGAIN_MS = 3_000
const PROBE_TIMEOUT_MS = 1_500
// Without OSC 133 or a child ever seen, stop waiting so a stuck shell never leaves Installing forever.
const NO_START_TIMEOUT_MS = 60_000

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
      let finished = false
      let seenRunning = false
      const finish = (): void => {
        if (!finished) {
          finished = true
          ended()
        }
      }
      const tabOf = () =>
        useAppStore.getState().tabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
      const stopListening = onTerminalCommandFinished((detail) => {
        if (detail.worktreeId === worktreeId) {
          finish()
        }
      })
      // Main still emits OSC 133;D while the box is hidden and InstallerTerminal is unmounted.
      const stopSideEffects = window.api?.pty?.onSideEffect?.((batch) => {
        if (
          !batch.replay &&
          batch.ptyId === tabOf()?.ptyId &&
          batch.facts.some((fact) => fact.kind === 'command-finished')
        ) {
          finish()
        }
      })
      const look = async (): Promise<void> => {
        const state = useAppStore.getState()
        const tab = state.tabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
        if (!tab) {
          finish()
          return
        }
        if (!tab.ptyId || state.pendingStartupByTabId[tabId] !== undefined) {
          if (Date.now() - startedAt >= NO_START_TIMEOUT_MS) {
            finish()
          }
          return
        }
        const seen = await withTimeout(
          inspectRuntimeTerminalProcess(tab.ptyId, { scanChildProcesses: true }).catch(() => null),
          PROBE_TIMEOUT_MS,
          null
        )
        if (finished) {
          return
        }
        if (
          !tabOf() ||
          (isClientOnlyUnverifiableInspection(seen) && seen.reason === 'terminal_gone')
        ) {
          finish()
        } else if (
          seen &&
          !isClientOnlyUnverifiableInspection(seen) &&
          seen.childProcessEvidence !== 'unverifiable'
        ) {
          if (agentInstallerProgress(seen, agent) !== 'ended') {
            seenRunning = true
          } else if (seenRunning || Date.now() - startedAt >= NO_START_TIMEOUT_MS) {
            finish()
          }
        }
      }
      // Shells without OSC 133 fall back to process checks: seen running once, then gone.
      const stopLooking = installWindowVisibilityInterval({
        run: () => void look(),
        intervalMs: LOOK_AGAIN_MS
      })
      return () => {
        finished = true
        stopListening()
        stopSideEffects?.()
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
