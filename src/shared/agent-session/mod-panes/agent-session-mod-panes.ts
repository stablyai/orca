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
  'ToolResult',
  /** A row of the mod's own between messages; its instance is the row's request id. */
  'Placed',
  /** The chat's look; instances `theme`, `backdrop`, `sound:<hash>` and `style:<hash>`. */
  'Theme'
] as const
export type AgentSessionModSiteComponent = (typeof AGENT_SESSION_MOD_SITE_COMPONENTS)[number]

/** One drawn instance of a site: a transcript row's own id, or a fixed name for a single one. */
export type AgentSessionModSite = { component: AgentSessionModSiteComponent; instanceId: string }

/** A row a mod put in the conversation with `$.ui.place`. */
export type AgentSessionModPlacedRow = {
  plugin: string
  id: string
  /** The instance its drawing is asked for under. */
  requestId: string
  /** The provider's id of the message it follows; null when it followed none. */
  afterUuid: string | null
  /** Host time it belongs at; null when the message it follows was not seen go by. */
  at: number | null
}

/** A mini-app (`Client`) in a drawing: which one, where it is drawn and by whose module. */
export type AgentSessionModClientAddress = {
  plugin: string
  client: string
  module: string
  component: AgentSessionModSiteComponent | 'Pane'
  instanceId: string
}

export type AgentSessionModClientEvent =
  | { type: 'press' }
  | { type: 'input'; kind: 'change' | 'submit'; value: string }
  | { type: 'select'; value: string }

/** Which of the agent's surfaces draws: a phone's trees and handles are its own. */
export type AgentSessionModSurface = 'desktop' | 'mobile'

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
  /** Every placed row there is, in order. */
  | { type: 'placed'; rows: AgentSessionModPlacedRow[] }
  | { type: 'toast'; plugin: string; text: string; timeoutMs: number | null }
  /** `reader` is who pressed the button this comes from; null when no press did. */
  | { type: 'ask'; askId: string; reader: string | null; ask: AgentSessionModAsk }
  /** The agent no longer waits for it: a window yet to act must not. */
  | { type: 'ask-ended'; askId: string }

/** What a drawn element carries so the agent can run its handler. */
export type AgentSessionModPaneHandle = { plugin: string; handle: number; key?: string }

export type AgentSessionModPaneOperation =
  /** The panel's size in monospace cells: the agent lays its tree out in these. */
  | {
      action: 'render'
      paneId: string
      columns: number
      rows: number
      surface?: AgentSessionModSurface
    }
  /** `props` is what Orca would draw there, in Claude Code's own prop names. */
  | ({
      action: 'render-site'
      props: Record<string, unknown>
      columns: number
      rows: number
      surface?: AgentSessionModSurface
    } & AgentSessionModSite)
  /** `reader` names the window pressing, which then answers what the press's handler asks. */
  | ({
      action: 'press'
      href?: string
      reader?: string
      surface?: AgentSessionModSurface
    } & AgentSessionModPaneHandle)
  /** Sent before acting on an ask: the first window gets a `claimId`, while it still counts. */
  | { action: 'claim'; askId: string }
  /** `claimId` is the claim's, so only the window that holds the ask ends it. */
  | ({ action: 'answer'; askId: string; claimId: string } & AgentSessionModAskAnswer)
  /** With a `component`, `paneId` is that site's instance id. */
  | ({
      action: 'input'
      paneId: string
      component?: AgentSessionModSiteComponent
      kind: 'change' | 'submit'
      value: string
      surface?: AgentSessionModSurface
    } & AgentSessionModPaneHandle)
  | ({
      action: 'select'
      paneId: string
      component?: AgentSessionModSiteComponent
      value: string
      surface?: AgentSessionModSurface
    } & AgentSessionModPaneHandle)
  /** The compiled modules a plugin's mini-apps run. */
  | { action: 'client-module'; plugin: string }
  /** What a running mini-app posted to its plugin. */
  | ({
      action: 'client-message'
      data: unknown
      surface?: AgentSessionModSurface
    } & AgentSessionModClientAddress)
  /** A press inside one, told to its plugin before the mini-app's own handler runs. */
  | ({
      action: 'client-press'
      element: string
      event: AgentSessionModClientEvent
      surface?: AgentSessionModSurface
    } & AgentSessionModClientAddress)
  | { action: 'close'; paneId: string }
  | { action: 'show'; paneId: string }
  /** null hands the keyboard back to the composer, or declines a pane's request for it. */
  | { action: 'focus'; paneId: string | null }

export type AgentSessionModPaneResult =
  /** `tree` answers a render: the agent's drawing, unchecked until the panel reads it. For a site,
   *  `props` are Orca's as the mods rewrote them, and `hooked` is false when no mod draws there. For
   *  a mini-app's message, `props` are its next ones. */
  | {
      status: 'ok'
      tree?: unknown
      props?: Record<string, unknown>
      hooked?: boolean
      /** Each drawn mini-app's plugin, and the hash of the modules it now runs. */
      clientModules?: Record<string, string>
      /** Answers `client-module`, unchecked. */
      module?: unknown
      /** Answers `client-message` and `client-press`: false when the plugin did not take it. */
      handled?: boolean
      /** Answers `claim`; absent when the ask is another window's or over. */
      claimId?: string
    }
  | { status: 'not-running' }
  | { status: 'unsupported' }
  | { status: 'failed'; message: string | null }

/** The ids Claude Code gives panes: 1 to 64 of letters, digits, `_`, `-`. */
export const AGENT_SESSION_MOD_PANE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
