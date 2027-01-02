import { translate } from '@/i18n/i18n'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  inspectionShowsSameRunningCommand,
  parseExpectedCommandInvocation
} from '@/components/native-chat/host-access/host-command-invocation-match'
import { subscribeToPtyExit } from '@/components/terminal-pane/pty-transport/delivery/pty-dispatcher'
import { observePtyOutput } from '@/lib/agent-session/messaging/paste/agent-draft-readiness'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import { agentSessionInstallCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { createOsc133CommandFinishedScanner } from '#shared/terminal/output/terminal-osc133-command-finished'
import { agentInstallerProgress } from '#shared/terminal/pty/lifecycle/agent-installer-progress'
import { brandEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'

const LOOK_AGAIN_MS = 3_000
const PROBE_TIMEOUT_MS = 1_500
// Counts only once the terminal exists, so a hidden box never spends it before starting.
const NO_START_TIMEOUT_MS = 60_000

/** One press on Install: its terminal tab holds the command, and the box only shows that tab. */
export type InstallerRun = {
  tabId: string
  worktreeId: string
  onEnded: (ended: () => void) => () => void
  close: () => void
}

let runs = 0

/** Runs the maker's installer on this computer. */
export function startInstaller(agent: HostAccountSignInProvider): InstallerRun {
  const worktreeId = brandEphemeralSetupTerminalWorktreeId(`account-${agent}-${(runs += 1)}`, null)
  const command = agentSessionInstallCommand(agent, isWindowsUserAgent() ? 'win32' : 'linux')
  const expected = command ? parseExpectedCommandInvocation(command.split('|')[0]) : null
  const { id: tabId } = appStoreActions.createTab(worktreeId, undefined, undefined, {
    activate: false,
    recordInteraction: false,
    forceHostRuntime: true,
    // Codex's installer ends by asking whether to start Codex, and would wait there.
    pendingStartup: { command: command ?? '', env: { CODEX_NON_INTERACTIVE: '1' } }
  })
  appStoreActions.setActiveTabForWorktree(worktreeId, tabId)
  const label = getAgentLabel(agent)
  appStoreActions.setTabCustomTitle(
    tabId,
    translate('accounts.directory.installerTerminal', '{{agent}} CLI', { agent: label }),
    { recordInteraction: false }
  )
  const tabOf = () => useAppStore.getState().tabsByWorktree[worktreeId]?.find((t) => t.id === tabId)
  const onEnded = (ended: () => void): (() => void) => {
    let finished = false
    let osc133 = false
    let seenRunning = false
    let ptyId: string | null = null
    let startedAt = 0
    let stopLooking: (() => void) | null = null
    let bindingStops: ((() => void) | undefined)[] = []
    const stopFallback = () => (stopLooking?.(), (stopLooking = null))
    const stopBinding = () => (stopFallback(), bindingStops.splice(0).forEach((s) => s?.()))
    const finish = () => !finished && ((finished = true), stopBinding(), ended())
    const look = async (bound: string): Promise<void> => {
      const elapsed = Date.now() - startedAt
      if (finished || osc133 || ptyId !== bound || elapsed < LOOK_AGAIN_MS) {
        return
      }
      if (useAppStore.getState().pendingStartupByTabId[tabId] !== undefined) {
        return void (elapsed >= NO_START_TIMEOUT_MS && finish())
      }
      const seen = await withTimeout(
        inspectRuntimeTerminalProcess(bound, {
          scanChildProcesses: true,
          includeForegroundCommandLines: true
        }).catch(() => null),
        PROBE_TIMEOUT_MS,
        null
      )
      if (finished || osc133 || ptyId !== bound) {
        return
      }
      const progress = agentInstallerProgress(seen, agent)
      if (!tabOf() || (seen?.verdict === 'unverifiable' && seen.reason === 'terminal_gone')) {
        finish()
      } else if (progress !== 'ended') {
        seenRunning ||=
          progress === 'agentInFront' || inspectionShowsSameRunningCommand(seen, expected)
      } else if (seenRunning || Date.now() - startedAt >= NO_START_TIMEOUT_MS) {
        finish()
      }
    }
    const syncPty = (): void => {
      const tab = tabOf()
      const next = tab?.ptyId ?? useAppStore.getState().ptyIdsByTabId[tabId]?.[0] ?? null
      if (finished || !tab || !next || next === ptyId) {
        return void (!finished && !tab && ptyId && finish())
      }
      stopBinding()
      ptyId = next
      osc133 = seenRunning = false
      startedAt = Date.now()
      const pty = window.api?.pty
      const scanner = createOsc133CommandFinishedScanner(
        () => osc133 && ptyId === next && finish(),
        () => ptyId === next && ((osc133 = true), stopFallback())
      )
      // Main still emits OSC 133;D while the box is hidden and daemon thins raw bytes.
      const onFact = (b: { replay?: boolean; ptyId: string; facts: { kind: string }[] }) =>
        !b.replay &&
        ptyId === next &&
        b.ptyId === next &&
        b.facts.some((f) => f.kind === 'command-finished') &&
        finish()
      bindingStops = [pty?.onSideEffect?.(onFact), () => scanner.reset()]
      if (typeof pty?.onData === 'function') {
        bindingStops.push(
          observePtyOutput(next, scanner.scan, () => {}),
          subscribeToPtyExit(next, () => ptyId === next && finish())
        )
      }
      const tick = () => void look(next)
      stopLooking =
        finished || osc133
          ? null
          : installWindowVisibilityInterval({ run: tick, intervalMs: LOOK_AGAIN_MS })
    }
    const stopStore = subscribeAppStoreKeys(['tabsByWorktree', 'ptyIdsByTabId'], syncPty)
    syncPty()
    return () => ((finished = true), stopBinding(), stopStore())
  }
  const close = (): void => {
    const state = useAppStore.getState()
    if (state.tabsByWorktree[worktreeId]?.length) {
      appStoreActions.closeTab(tabId, { recordInteraction: false, reason: 'cleanup' })
    }
    if (worktreeId in state.tabsByWorktree) {
      appStoreActions.purgeWorktreeTerminalState([worktreeId])
    }
  }
  return { tabId, worktreeId, onEnded, close }
}
