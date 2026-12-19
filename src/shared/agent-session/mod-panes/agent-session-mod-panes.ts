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

/** The parts of the chat itself a mod may draw over or around (`ui.render` components). */
export const AGENT_SESSION_MOD_SITE_COMPONENTS = [
  'AbovePrompt',
  'BesidePrompt',
  'PromptHint',
  'SessionMode',
  'Spinner',
  'UserMessage',
  'AssistantMessage',
  'ToolUse',
  'ToolResult'
] as const
export type AgentSessionModSiteComponent = (typeof AGENT_SESSION_MOD_SITE_COMPONENTS)[number]

/** One drawn instance of a site: a transcript row's own id, or a fixed name for a single one. */
export type AgentSessionModSite = { component: AgentSessionModSiteComponent; instanceId: string }

/** A mod's one-line `$.ui.status`. */
export type AgentSessionModStatusLine = { plugin: string; text: string }

/** What a mod's handler asks of the app: `$.ui.copy`, `$.prompt.fill` and `$.prompt.read`. */
export type AgentSessionModAsk =
  | { kind: 'copy'; text: string }
  | { kind: 'fill'; text: string; mode: 'replace' | 'append' | 'insert'; cursor: number | null }
  | { kind: 'read' }

export type AgentSessionModAskAnswer = { done: boolean; text?: string; cursor?: number }

export type AgentSessionModPaneEvent =
  | { type: 'roster'; roster: AgentSessionModPaneRoster }
  /** Draw these panes and chat sites again; null means every one. */
  | { type: 'invalidate'; paneIds: string[] | null; sites?: AgentSessionModSite[] | null }
  /** `live` while the agent answers for the chat's sites. Sent once on subscribe, then on change. */
  | { type: 'chrome'; live: boolean; status: AgentSessionModStatusLine[] }
  | { type: 'toast'; plugin: string; text: string; timeoutMs: number | null }
  /** `reader` is who pressed the button this comes from; null when no press did. */
  | { type: 'ask'; askId: string; reader: string | null; ask: AgentSessionModAsk }

/** What a drawn element carries so the agent can run its handler. */
export type AgentSessionModPaneHandle = { plugin: string; handle: number; key?: string }

export type AgentSessionModPaneOperation =
  /** The panel's size in monospace cells: the agent lays its tree out in these. */
  | { action: 'render'; paneId: string; columns: number; rows: number }
  /** `props` is what Orca would draw there, in Claude Code's own prop names. */
  | ({
      action: 'render-site'
      props: Record<string, unknown>
      columns: number
      rows: number
    } & AgentSessionModSite)
  /** `reader` names the window pressing, which then answers what the press's handler asks. */
  | ({ action: 'press'; href?: string; reader?: string } & AgentSessionModPaneHandle)
  | ({ action: 'answer'; askId: string } & AgentSessionModAskAnswer)
  /** With a `component`, `paneId` is that site's instance id. */
  | ({
      action: 'input'
      paneId: string
      component?: AgentSessionModSiteComponent
      kind: 'change' | 'submit'
      value: string
    } & AgentSessionModPaneHandle)
  | ({
      action: 'select'
      paneId: string
      component?: AgentSessionModSiteComponent
      value: string
    } & AgentSessionModPaneHandle)
  | { action: 'close'; paneId: string }
  | { action: 'show'; paneId: string }
  /** null hands the keyboard back to the composer, or declines a pane's request for it. */
  | { action: 'focus'; paneId: string | null }

export type AgentSessionModPaneResult =
  /** `tree` answers a render: the agent's drawing, unchecked until the panel reads it. For a site,
   *  `props` are Orca's as the mods rewrote them, and `hooked` is false when no mod draws there. */
  | { status: 'ok'; tree?: unknown; props?: Record<string, unknown>; hooked?: boolean }
  | { status: 'not-running' }
  | { status: 'unsupported' }
  | { status: 'failed'; message: string | null }

/** The ids Claude Code gives panes: 1 to 64 of letters, digits, `_`, `-`. */
export const AGENT_SESSION_MOD_PANE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
