/**
 * A queued startup clears only after the pane owns a concrete PTY. Until then the tab exists
 * but its command has not reached a terminal, so a caller must not retire the surface it replaced.
 */
export type TerminalTabStartupState = {
  tabsByWorktree: Record<string, readonly { id: string; ptyId: string | null }[]>
  pendingStartupByTabId: Record<string, unknown>
}

type TerminalTabStartupStatus = 'pending' | 'started' | 'gone'

function findTerminalTab(
  state: TerminalTabStartupState,
  tabId: string
): { id: string; ptyId: string | null } | undefined {
  for (const tabs of Object.values(state.tabsByWorktree)) {
    const tab = tabs.find((candidate) => candidate.id === tabId)
    if (tab) {
      return tab
    }
  }
  return undefined
}

function terminalTabStartupStatus(
  state: TerminalTabStartupState,
  tabId: string
): TerminalTabStartupStatus {
  const tab = findTerminalTab(state, tabId)
  if (!tab) {
    return 'gone'
  }
  // The startup command is spent on the pane's first PTY bind; a later command failure is not
  // part of this signal, so callers still own their own failure handling.
  return state.pendingStartupByTabId[tabId] === undefined && tab.ptyId ? 'started' : 'pending'
}

export function waitForTerminalTabStartup(args: {
  tabId: string
  getState: () => TerminalTabStartupState
  subscribe: (listener: () => void) => () => void
  timeoutMs?: number
}): Promise<boolean> {
  const { tabId, getState, subscribe, timeoutMs = 15_000 } = args
  const current = terminalTabStartupStatus(getState(), tabId)
  if (current === 'started') {
    return Promise.resolve(true)
  }
  if (current === 'gone') {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    let settled = false
    let stop = (): void => {}
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (started: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      stop()
      resolve(started)
    }
    timer = setTimeout(() => finish(false), timeoutMs)
    stop = subscribe(() => {
      const status = terminalTabStartupStatus(getState(), tabId)
      if (status === 'started') {
        finish(true)
      } else if (status === 'gone') {
        finish(false)
      }
    })
    // Close the gap between the first read and the subscription.
    const afterSubscribe = terminalTabStartupStatus(getState(), tabId)
    if (afterSubscribe === 'started') {
      finish(true)
    } else if (afterSubscribe === 'gone') {
      finish(false)
    }
  })
}
