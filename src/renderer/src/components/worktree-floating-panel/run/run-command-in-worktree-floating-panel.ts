import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  buildStartupCommandSubmission,
  isBracketedPasteSafeShell
} from '../../../../../shared/shell/launch/startup-command-submission'
import {
  createOsc133CommandOutputCapture,
  type CapturedCommandOutput
} from '../../../../../shared/terminal/output/terminal-osc133-command-output-capture'
import { subscribeToPtyData } from '../../terminal-pane/pty-transport/delivery/pty-data-sidecar-subscriptions'
import { subscribeToPtyExit } from '../../terminal-pane/pty-transport/delivery/pty-dispatcher'
import { canOfferWorktreeFloatingPanel } from '../worktree-floating-panel-availability'

// POSIX shells Orca marks commands in (OSC 133); any other foreground shell gets a fresh tab,
// since a command it never marks would never report finishing.
const MARKED_POSIX_SHELLS = new Set(['bash', 'zsh'])

// A shell a run is typing into or watching: a second run goes to a fresh tab, not into the first's command.
const claimedPtyIds = new Set<string>()

export type WorktreeFloatingPanelRun = {
  /** The command's output once its shell reports it finished; null when the terminal went away
   *  first or the run was cancelled. */
  finished: Promise<CapturedCommandOutput | null>
  /** Stops waiting for the output; the command itself keeps running in the panel. */
  cancel: () => void
}

type OnCancel = (cancel: () => void) => void

function livePtyIdOf(state: AppState, terminalTabId: string): string | null {
  const layout = state.terminalLayoutsByTabId[terminalTabId]
  const leafPtyId = layout?.activeLeafId ? layout.ptyIdsByLeafId?.[layout.activeLeafId] : undefined
  return leafPtyId ?? state.ptyIdsByTabId[terminalTabId]?.[0] ?? null
}

function shellName(processName: string | null): string | null {
  const base = processName?.split(/[\\/]/).pop()?.toLowerCase().replace(/^-/, '')
  return base ? base.replace(/\.exe$/, '') : null
}

/** Claims the panel's visible terminal when its shell waits at a prompt with nothing running. */
async function claimIdlePanelShell(
  worktreeId: string
): Promise<{ ptyId: string; shell: string } | null> {
  const state = useAppStore.getState()
  const group = state.groupsByWorktree[worktreeId]?.find((entry) => entry.floating === true)
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (entry) => entry.id === group?.activeTabId
  )
  const ptyId = tab?.contentType === 'terminal' ? livePtyIdOf(state, tab.entityId) : null
  if (!ptyId || claimedPtyIds.has(ptyId)) {
    return null
  }
  const [busy, foreground] = await Promise.all([
    window.api.pty.hasChildProcesses(ptyId),
    window.api.pty.getForegroundProcess(ptyId)
  ])
  const shell = shellName(foreground)
  // Checked again after the wait: another run may have claimed it meanwhile.
  if (busy || !shell || !MARKED_POSIX_SHELLS.has(shell) || claimedPtyIds.has(ptyId)) {
    return null
  }
  claimedPtyIds.add(ptyId)
  return { ptyId, shell }
}

/** The new tab's PTY once it spawns; null if the tab closes first. */
function waitForPtyId(
  worktreeId: string,
  terminalTabId: string,
  onCancel: OnCancel
): Promise<string | null> {
  const read = (state: AppState): string | null | undefined =>
    state.tabsByWorktree[worktreeId]?.some((tab) => tab.id === terminalTabId)
      ? (livePtyIdOf(state, terminalTabId) ?? undefined)
      : null
  return new Promise((resolve) => {
    const settle = (ptyId: string | null): void => {
      unsubscribe()
      resolve(ptyId)
    }
    const unsubscribe = useAppStore.subscribe((state) => {
      const ptyId = read(state)
      if (ptyId !== undefined) {
        settle(ptyId)
      }
    })
    onCancel(() => settle(null))
    const ptyId = read(useAppStore.getState())
    if (ptyId !== undefined) {
      settle(ptyId)
    }
  })
}

function captureCommandOutput(
  ptyId: string,
  onCancel: OnCancel
): Promise<CapturedCommandOutput | null> {
  claimedPtyIds.add(ptyId)
  return new Promise((resolve) => {
    const capture = createOsc133CommandOutputCapture()
    let settled = false
    const settle = (result: CapturedCommandOutput | null): void => {
      if (settled) {
        return
      }
      settled = true
      stopData()
      stopExit()
      claimedPtyIds.delete(ptyId)
      resolve(result)
    }
    const stopData = subscribeToPtyData(ptyId, (data) => {
      const result = capture.push(data)
      if (result) {
        settle(result)
      }
    })
    const stopExit = subscribeToPtyExit(ptyId, () => settle(null))
    onCancel(() => settle(null))
  })
}

/** Runs a shell command in the worktree's floating panel, shown: in its terminal when that shell is
 *  idle, else in a new panel tab. Null when the workspace offers no panel. */
export function runCommandInWorktreeFloatingPanel(
  worktreeId: string,
  command: string
): WorktreeFloatingPanelRun | null {
  if (!canOfferWorktreeFloatingPanel(useAppStore.getState(), worktreeId)) {
    return null
  }
  let cancelled = false
  let cancelStep = (): void => {}
  const onCancel: OnCancel = (cancel) => {
    cancelStep = cancel
  }
  const finished = (async () => {
    const idle = await claimIdlePanelShell(worktreeId)
    if (cancelled) {
      if (idle) {
        claimedPtyIds.delete(idle.ptyId)
      }
      return null
    }
    if (idle) {
      useAppStore.getState().setWorktreeFloatingPanelOpen(worktreeId, true)
      // Subscribe before writing so the command's start mark cannot slip past.
      const output = captureCommandOutput(idle.ptyId, onCancel)
      const bracketedPasteSafe = isBracketedPasteSafeShell({
        shellName: idle.shell,
        waitsForShellReady: true
      })
      // Ctrl-U first: text left typed at the prompt would otherwise join the command and run with it.
      window.api.pty.write(
        idle.ptyId,
        `\x15${buildStartupCommandSubmission(command, { bracketedPasteSafe })}`,
        'driving'
      )
      return output
    }
    const terminalTabId = useAppStore
      .getState()
      .openTerminalInWorktreeFloatingPanel(worktreeId, command)
    const ptyId = terminalTabId ? await waitForPtyId(worktreeId, terminalTabId, onCancel) : null
    return ptyId && !cancelled ? captureCommandOutput(ptyId, onCancel) : null
  })()
  return {
    finished,
    cancel: () => {
      cancelled = true
      cancelStep()
    }
  }
}
