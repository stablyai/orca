export type InitialSessionTerminalAutoCreateInput = {
  newlyCreatedWorkspace: boolean
  connected: boolean
  tabsLoaded: boolean
  visibleTabCount: number
  hasActiveTerminalHandle: boolean
  createInFlight: boolean
  sawSessionTabs: boolean
  autoCreatedForWorktree: boolean
}

// Only an always-empty newly created workspace auto-creates: once tabs existed, later emptiness may be an intentional close and must not resurrect a terminal.
export function shouldAutoCreateInitialSessionTerminal(
  input: InitialSessionTerminalAutoCreateInput
): boolean {
  if (!input.newlyCreatedWorkspace || !input.connected || !input.tabsLoaded) {
    return false
  }
  if (input.visibleTabCount > 0 || input.hasActiveTerminalHandle) {
    return false
  }
  if (input.createInFlight || input.autoCreatedForWorktree) {
    return false
  }
  return !input.sawSessionTabs
}

export type RequestedSessionTerminalInput = {
  /** The pending one-shot request's token, or null when none arrived. */
  request: string | null
  /** The token this page already created a shell for. */
  appliedRequest: string | null
  connected: boolean
  tabsLoaded: boolean
  createInFlight: boolean
}

// An explicit "Open terminal" always adds a shell, even beside existing tabs, but each request creates at most one.
export function shouldCreateRequestedSessionTerminal(
  input: RequestedSessionTerminalInput
): boolean {
  if (!input.request || input.request === input.appliedRequest) {
    return false
  }
  return input.connected && input.tabsLoaded && !input.createInFlight
}
