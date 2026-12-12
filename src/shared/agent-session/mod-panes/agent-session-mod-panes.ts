/** A side pane a Claude Code mod opened with `$.ui.open`, as the agent lists it. */
export type AgentSessionModPane = {
  id: string
  /** Plugin-authored text: draw it as text, never as markup. */
  title: string
  plugin: string
}

export type AgentSessionModPaneRoster = {
  /** In open order. */
  panes: AgentSessionModPane[]
  shownId: string | null
  /** The pane the person gave the keyboard; null while the composer has it. */
  focusedId: string | null
  /** A pane that asked for the keyboard and no surface has answered yet. */
  focusRequestedId: string | null
}

export const EMPTY_AGENT_SESSION_MOD_PANE_ROSTER: AgentSessionModPaneRoster = {
  panes: [],
  shownId: null,
  focusedId: null,
  focusRequestedId: null
}

export type AgentSessionModPaneEvent =
  | { type: 'roster'; roster: AgentSessionModPaneRoster }
  /** Draw these panes again; null means every pane. */
  | { type: 'invalidate'; paneIds: string[] | null }

/** What a drawn element carries so the agent can run its handler. */
export type AgentSessionModPaneHandle = { plugin: string; handle: number; key?: string }

export type AgentSessionModPaneOperation =
  /** The panel's size in monospace cells: the agent lays its tree out in these. */
  | { action: 'render'; paneId: string; columns: number; rows: number }
  | ({ action: 'press'; href?: string } & AgentSessionModPaneHandle)
  | ({
      action: 'input'
      paneId: string
      kind: 'change' | 'submit'
      value: string
    } & AgentSessionModPaneHandle)
  | ({ action: 'select'; paneId: string; value: string } & AgentSessionModPaneHandle)
  | { action: 'close'; paneId: string }
  | { action: 'show'; paneId: string }
  /** null hands the keyboard back to the composer, or declines a pane's request for it. */
  | { action: 'focus'; paneId: string | null }

export type AgentSessionModPaneResult =
  /** `tree` answers `render`: the agent's drawing, unchecked until the panel reads it. */
  | { status: 'ok'; tree?: unknown }
  | { status: 'not-running' }
  | { status: 'unsupported' }
  | { status: 'failed'; message: string | null }

/** The ids Claude Code gives panes: 1 to 64 of letters, digits, `_`, `-`. */
export const AGENT_SESSION_MOD_PANE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
