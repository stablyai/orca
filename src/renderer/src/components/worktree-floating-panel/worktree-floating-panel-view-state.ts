import {
  parseFloatingTerminalPanelBounds,
  type FloatingTerminalPanelCommittedBounds
} from '../floating-terminal/geometry/floating-terminal-panel-bounds'

// Presentation is per client: it stays in this window's storage, never in the shared session.
export const WORKTREE_FLOATING_PANEL_STORAGE_KEY = 'orca-worktree-floating-panel-v1'

export type WorktreeFloatingPanelViewState = {
  open: boolean
  bounds?: FloatingTerminalPanelCommittedBounds
}

function parseViewState(value: unknown): WorktreeFloatingPanelViewState | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const bounds = parseFloatingTerminalPanelBounds(
    JSON.stringify('bounds' in value ? (value.bounds ?? null) : null)
  )
  return { open: 'open' in value && value.open === true, ...(bounds ? { bounds } : {}) }
}

export function readWorktreeFloatingPanelViewStates(): Record<
  string,
  WorktreeFloatingPanelViewState
> {
  try {
    const serialized = window.localStorage.getItem(WORKTREE_FLOATING_PANEL_STORAGE_KEY)
    const parsed: unknown = serialized ? JSON.parse(serialized) : null
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const states: Record<string, WorktreeFloatingPanelViewState> = {}
    for (const [worktreeId, value] of Object.entries(parsed)) {
      const state = parseViewState(value)
      if (state) {
        states[worktreeId] = state
      }
    }
    return states
  } catch {
    return {}
  }
}

export function persistWorktreeFloatingPanelViewState(
  worktreeId: string,
  patch: Partial<WorktreeFloatingPanelViewState>
): void {
  try {
    const states = readWorktreeFloatingPanelViewStates()
    states[worktreeId] = { ...(states[worktreeId] ?? { open: false }), ...patch }
    window.localStorage.setItem(WORKTREE_FLOATING_PANEL_STORAGE_KEY, JSON.stringify(states))
  } catch {
    // Why: storage can be unavailable or full; losing the restore is not worth a crash.
  }
}
