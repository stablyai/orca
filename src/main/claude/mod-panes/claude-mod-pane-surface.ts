import {
  EMPTY_AGENT_SESSION_MOD_PANE_ROSTER,
  type AgentSessionModPaneOperation,
  type AgentSessionModPaneResult,
  type AgentSessionModPaneRoster
} from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { agentSessionMcpFailureMessage } from '../../../shared/agent-session/options/protocol/agent-session-mcp'
import {
  isClaudeQueryClosed,
  type ClaudeControlSurface
} from '../sdk-transport/claude-agent-sdk-control-requests'
import type {
  ClaudeRawControlRequest,
  ClaudeUiRequest
} from '../sdk-transport/claude-ui-control-request'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import { isProviderRecord } from '../../provider-process/provider-json-record'
import {
  CLAUDE_UI_SURFACE_CAPABILITY,
  isClaudeModPaneRosterFrame,
  readClaudeModPaneInvalidation,
  readClaudeModPaneRoster
} from './claude-mod-pane-frames'

const SURFACE = 'desktop'
const CLIENT_ID = 'orca-desktop'
// Until the panel measures itself; each render sends the panel's own size.
const ATTACH_VIEWPORT = { columns: 60, rows: 40, isFullscreen: true }
// The elements the panel draws; the CLI sends an empty Box in place of one a surface leaves out.
const DRAWS = ['Input', 'Select', 'Progress']
const REQUEST_TIMEOUT_MS = 15_000
const SETUP_ATTEMPTS = 3
const SETUP_RETRY_MS = 1_000

export type ClaudeModPaneConnection = Pick<ClaudeControlSurface, 'uiRequest'> & {
  readonly closed: boolean
  readonly exited?: Promise<unknown>
}

export type ClaudeModPaneHubPort = {
  publish: (surface: ClaudeModPaneSurface, roster: AgentSessionModPaneRoster) => void
  invalidate: (surface: ClaudeModPaneSurface, paneIds: string[] | null) => void
  ended: (surface: ClaudeModPaneSurface) => void
}

function paneRequest(operation: AgentSessionModPaneOperation): ClaudeRawControlRequest {
  switch (operation.action) {
    case 'render':
      return {
        subtype: 'ui_render',
        surface: SURFACE,
        client_id: CLIENT_ID,
        component: 'Pane',
        instance_id: operation.paneId,
        props: { bodyColumns: operation.columns, placement: 'dock' },
        viewport: { columns: operation.columns, rows: operation.rows, isFullscreen: true }
      }
    case 'press':
      return {
        subtype: 'ui_press',
        plugin: operation.plugin,
        handle: operation.handle,
        ...(operation.key === undefined ? {} : { key: operation.key }),
        ...(operation.href === undefined ? {} : { href: operation.href }),
        surface: SURFACE,
        client_id: CLIENT_ID
      }
    case 'input':
    case 'select':
      return {
        subtype: operation.action === 'input' ? 'ui_input' : 'ui_select',
        plugin: operation.plugin,
        handle: operation.handle,
        ...(operation.key === undefined ? {} : { key: operation.key }),
        ...(operation.action === 'input' ? { kind: operation.kind } : {}),
        value: operation.value,
        component: 'Pane',
        instance_id: operation.paneId,
        surface: SURFACE
      }
    case 'close':
      return { subtype: 'ui_close', id: operation.paneId }
    case 'show':
      return { subtype: 'ui_pane_show', id: operation.paneId }
    case 'focus':
      return { subtype: 'ui_pane_focus', id: operation.paneId, surface: SURFACE }
  }
}

/** One agent process's mod panes, drawn by Orca as Claude Code's desktop surface. */
export class ClaudeModPaneSurface {
  private live = true
  private readonly ending = new AbortController()
  private current: AgentSessionModPaneRoster = EMPTY_AGENT_SESSION_MOD_PANE_ROSTER
  private rosterPushes = 0

  constructor(
    readonly sessionId: string,
    readonly connection: ClaudeModPaneConnection,
    private readonly hub: ClaudeModPaneHubPort
  ) {}

  /** Whether `capabilities` (the CLI's answer to initialize) says it draws panes for a surface. */
  static drawsFor(connection: ClaudeModPaneConnection, capabilities: readonly string[]): boolean {
    return connection.uiRequest !== undefined && capabilities.includes(CLAUDE_UI_SURFACE_CAPABILITY)
  }

  get roster(): AgentSessionModPaneRoster {
    return this.current
  }

  /** `isFullscreen` is what makes the CLI place panes on this client at all. */
  attach(): void {
    const send = this.connection.uiRequest
    if (!send) {
      return
    }
    void this.connection.exited?.then(() => this.end())
    void this.setUp(send)
  }

  // An attach that fails every try ends the surface; another attach from this client replaces it,
  // so a retry after a lost answer is safe. A failed roster read leaves the surface attached, with
  // the pushes it already took: a pane opened before the attach pushes nothing.
  private async setUp(send: ClaudeUiRequest): Promise<void> {
    const attach = {
      subtype: 'ui_attach',
      surface: SURFACE,
      client_id: CLIENT_ID,
      viewport: ATTACH_VIEWPORT,
      draws: DRAWS
    }
    const attached = await this.sendWithRetries('attach', () =>
      send(attach, { timeoutMs: REQUEST_TIMEOUT_MS })
    )
    if (!attached) {
      this.end()
      return
    }
    let pushesBefore = 0
    const read = await this.sendWithRetries('roster read', () => {
      pushesBefore = this.rosterPushes
      return send({ subtype: 'ui_panes', client_id: CLIENT_ID }, { timeoutMs: REQUEST_TIMEOUT_MS })
    })
    const roster = read ? readClaudeModPaneRoster(read.answer) : null
    // A push taken during the read may be newer than this answer, and every later change pushes.
    if (roster && this.live && this.rosterPushes === pushesBefore) {
      this.publish(roster)
    }
  }

  /** The answer of the first try that succeeds; null once the process ends or every try failed. */
  private async sendWithRetries(
    label: string,
    request: () => Promise<unknown>
  ): Promise<{ answer: unknown } | null> {
    for (let attempt = 1; attempt <= SETUP_ATTEMPTS; attempt += 1) {
      if (!this.live || this.connection.closed) {
        return null
      }
      try {
        return { answer: await request() }
      } catch (error) {
        if (attempt === SETUP_ATTEMPTS) {
          if (this.live) {
            console.warn(`[claude-mod-panes] ${label} failed`, agentSessionMcpFailureMessage(error))
          }
          return null
        }
        await delayUnlessAborted(SETUP_RETRY_MS * attempt, this.ending.signal)
      }
    }
    return null
  }

  /** True for a roster push this surface took, which no other reader should act on. */
  observe(message: Record<string, unknown>): boolean {
    if (!this.live) {
      return false
    }
    if (isClaudeModPaneRosterFrame(message)) {
      const roster = readClaudeModPaneRoster(message)
      if (roster) {
        this.rosterPushes += 1
        this.publish(roster)
      }
      return true
    }
    const invalidated = readClaudeModPaneInvalidation(message)
    if (invalidated !== undefined) {
      this.hub.invalidate(this, invalidated)
    }
    return false
  }

  async act(operation: AgentSessionModPaneOperation): Promise<AgentSessionModPaneResult> {
    const { connection } = this
    const send = connection.uiRequest
    if (!this.live || !send || connection.closed) {
      return { status: 'not-running' }
    }
    try {
      const answer = await send(paneRequest(operation), { timeoutMs: REQUEST_TIMEOUT_MS })
      if (operation.action !== 'render') {
        return { status: 'ok' }
      }
      return { status: 'ok', tree: isProviderRecord(answer) ? answer.tree : undefined }
    } catch (error) {
      if (connection.closed || isClaudeQueryClosed(error)) {
        return { status: 'not-running' }
      }
      return { status: 'failed', message: agentSessionMcpFailureMessage(error) }
    }
  }

  /** The process ended or the attach failed: its panes are gone. */
  end(): void {
    if (!this.live) {
      return
    }
    this.live = false
    this.ending.abort()
    this.current = EMPTY_AGENT_SESSION_MOD_PANE_ROSTER
    this.hub.ended(this)
  }

  private publish(roster: AgentSessionModPaneRoster): void {
    this.current = roster
    this.hub.publish(this, roster)
  }
}
