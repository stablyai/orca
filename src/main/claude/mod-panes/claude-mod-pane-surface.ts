import {
  EMPTY_AGENT_SESSION_MOD_PANE_ROSTER,
  type AgentSessionModAsk,
  type AgentSessionModPaneOperation,
  type AgentSessionModPaneResult,
  type AgentSessionModPaneRoster
} from '#shared/agent-session/mod-panes/agent-session-mod-panes'
import { agentSessionMcpFailureMessage } from '#shared/agent-session/options/protocol/agent-session-mcp'
import {
  isClaudeQueryClosed,
  type ClaudeControlSurface
} from '../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeUiRequest } from '../sdk-transport/claude-ui-control-request'
import { isPlainRecord } from '#shared/validation/plain-record'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { ClaudeModAsks } from './claude-mod-asks'
import {
  CLAUDE_UI_SURFACE_CAPABILITY,
  isClaudeModPaneRosterFrame,
  readClaudeModPaneInvalidation,
  readClaudeModPaneRoster,
  readClaudeModToast,
  type ClaudeModInvalidation
} from './claude-mod-pane-frames'
import {
  CLAUDE_MOD_CLIENT_IDS,
  claudeModAttachRequest,
  claudeModPaneRequest,
  readClaudeModPaneAnswer
} from './claude-mod-pane-requests'
import { ClaudeModPaneDrawings } from './claude-mod-pane-drawings'
import { ClaudeModPlacedRows } from './claude-mod-placed-rows'

const REQUEST_TIMEOUT_MS = 15_000
const SETUP_ATTEMPTS = 3
const SETUP_RETRY_MS = 1_000
const ROSTER_RETRY_MAX_MS = 30_000

export type ClaudeModPaneConnection = Pick<ClaudeControlSurface, 'uiRequest' | 'answerUiAsks'> & {
  readonly closed: boolean
  readonly exited?: Promise<unknown>
}

export type ClaudeModPaneHubPort = {
  publish: (surface: ClaudeModPaneSurface, roster: AgentSessionModPaneRoster) => void
  invalidate: (surface: ClaudeModPaneSurface, stale: ClaudeModInvalidation) => void
  toast: (
    surface: ClaudeModPaneSurface,
    toast: NonNullable<ReturnType<typeof readClaudeModToast>>
  ) => void
  /** False when no window reads this chat. */
  ask: (
    surface: ClaudeModPaneSurface,
    askId: string,
    reader: string | null,
    ask: AgentSessionModAsk
  ) => boolean
  askEnded: (surface: ClaudeModPaneSurface, askId: string, reader: string | null) => void
  placed: (surface: ClaudeModPaneSurface) => void
  /** The attach answered: the agent now draws the chat's sites. */
  attached: (surface: ClaudeModPaneSurface) => void
  ended: (surface: ClaudeModPaneSurface) => void
}

/** One agent process's mod panes, drawn by Orca as Claude Code's desktop surface. */
export class ClaudeModPaneSurface {
  private live = true
  private attached = false
  /** Ends the turn as a chat without panes would: a pane's ask for the keyboard taken while the
   *  attach is unanswered, called when that attach fails. */
  private unansweredFocus: (() => void) | null = null
  private readonly ending = new AbortController()
  private current: AgentSessionModPaneRoster = EMPTY_AGENT_SESSION_MOD_PANE_ROSTER
  private rosterPushes = 0
  /** A phone's own surface, attached once one draws here. */
  private mobile: Promise<unknown> | null = null
  readonly placedRows = new ClaudeModPlacedRows()
  private readonly drawings = new ClaudeModPaneDrawings()
  /** Whether this surface's answers reach the agent, so an attach may offer them. */
  private answersAsks = false
  private readonly asks = new ClaudeModAsks(
    (askId, reader, ask) => this.hub.ask(this, askId, reader, ask),
    (askId, reader) => this.hub.askEnded(this, askId, reader)
  )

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

  /** True while the agent answers for the chat's own sites. */
  get drawsSites(): boolean {
    return this.live && this.attached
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
  // so a retry after a lost answer is safe.
  private async setUp(send: ClaudeUiRequest): Promise<void> {
    this.answersAsks =
      this.connection.answerUiAsks?.((subtype, request, signal) =>
        this.asks.take(subtype, request, signal)
      ) ?? false
    const attach = claudeModAttachRequest('desktop', this.answersAsks)
    const attached = await this.attachWithRetries(() =>
      send(attach, { timeoutMs: REQUEST_TIMEOUT_MS })
    )
    if (!attached) {
      const unanswered = this.unansweredFocus
      this.end()
      unanswered?.()
      return
    }
    this.attached = true
    this.unansweredFocus = null
    this.hub.attached(this)
    await this.readRoster(send)
  }

  /** True once an attach answers; false once the process ends or every try failed. */
  private async attachWithRetries(request: () => Promise<unknown>): Promise<boolean> {
    for (let attempt = 1; attempt <= SETUP_ATTEMPTS; attempt += 1) {
      if (!this.live || this.connection.closed) {
        return false
      }
      try {
        await request()
        return true
      } catch (error) {
        if (attempt === SETUP_ATTEMPTS) {
          if (this.live) {
            console.warn('[claude-mod-panes] attach failed', agentSessionMcpFailureMessage(error))
          }
          return false
        }
        await delayUnlessAborted(SETUP_RETRY_MS * attempt, this.ending.signal)
      }
    }
    return false
  }

  // A pane opened before the attach pushes nothing until it changes, so the read goes on until the
  // CLI answers. A push ends it: it carries the whole roster, and every later change pushes too.
  private async readRoster(send: ClaudeUiRequest): Promise<void> {
    const pushesAtAttach = this.rosterPushes
    const unanswered = (): boolean =>
      this.live && !this.connection.closed && this.rosterPushes === pushesAtAttach
    for (let attempt = 1; unanswered(); attempt += 1) {
      try {
        const answer = await send(
          { subtype: 'ui_panes', client_id: CLAUDE_MOD_CLIENT_IDS.desktop },
          { timeoutMs: REQUEST_TIMEOUT_MS }
        )
        const roster = readClaudeModPaneRoster(answer)
        // A push taken during the read may be newer than this answer.
        if (roster && unanswered()) {
          this.publish(roster)
        }
        return
      } catch (error) {
        if (attempt === SETUP_ATTEMPTS && this.live) {
          console.warn(
            '[claude-mod-panes] roster read failed; still trying',
            agentSessionMcpFailureMessage(error)
          )
        }
        await delayUnlessAborted(
          Math.min(SETUP_RETRY_MS * attempt, ROSTER_RETRY_MAX_MS),
          this.ending.signal
        )
      }
    }
  }

  /** True for a roster push this surface took, which no other reader should act on.
   *  `unhandledFocus` ends the turn for a push that asks for the keyboard. */
  observe(message: Record<string, unknown>, unhandledFocus?: () => void): boolean {
    if (!this.live) {
      return false
    }
    if (isClaudeModPaneRosterFrame(message)) {
      // Until the attach answers, the pane asking may yet have no panel to open in. Every push
      // repeats an ask nobody has answered, so one without it ends the wait.
      this.unansweredFocus = this.attached ? null : (unhandledFocus ?? null)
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
      return false
    }
    if (this.placedRows.observe(message)) {
      this.hub.placed(this)
      return true
    }
    const toast = readClaudeModToast(message)
    if (toast) {
      this.hub.toast(this, toast)
      return true
    }
    return false
  }

  async act(operation: AgentSessionModPaneOperation): Promise<AgentSessionModPaneResult> {
    if (operation.action === 'claim') {
      const claimId = this.asks.claim(operation.askId)
      return { status: 'ok', ...(claimId === undefined ? {} : { claimId }) }
    }
    if (operation.action === 'answer') {
      this.asks.answer(operation.askId, operation.claimId, operation)
      return { status: 'ok' }
    }
    const { connection } = this
    const send = connection.uiRequest
    if (!this.live || !send || connection.closed) {
      return { status: 'not-running' }
    }
    try {
      const pressId =
        operation.action === 'press' && operation.reader
          ? this.asks.pressed(operation.reader)
          : undefined
      if ('surface' in operation && operation.surface === 'mobile') {
        await this.attachMobile(send)
      }
      const ask = (asked: Parameters<typeof claudeModPaneRequest>[0]): Promise<unknown> =>
        send(claudeModPaneRequest(asked, pressId), { timeoutMs: REQUEST_TIMEOUT_MS })
      let answer = await ask(operation)
      if (operation.action === 'render') {
        this.drawings.add(operation, isPlainRecord(answer) ? answer.tree : null)
      } else if ('handle' in operation && isPlainRecord(answer) && answer.handled === false) {
        // Another reader drew the pane since: draw it again and use the same element there.
        const stale = this.drawings.find(operation.handle)
        const redrawn = stale && (await ask(stale.render))
        const handle = stale?.handleIn(isPlainRecord(redrawn) ? redrawn.tree : null) ?? null
        if (handle !== null) {
          answer = await ask({ ...operation, handle })
        }
      }
      return readClaudeModPaneAnswer(operation.action, answer)
    } catch (error) {
      if (connection.closed || isClaudeQueryClosed(error)) {
        return { status: 'not-running' }
      }
      return { status: 'failed', message: agentSessionMcpFailureMessage(error) }
    }
  }

  private attachMobile(send: ClaudeUiRequest): Promise<unknown> {
    this.mobile ??= send(claudeModAttachRequest('mobile', this.answersAsks), {
      timeoutMs: REQUEST_TIMEOUT_MS
    }).catch((error: unknown) => {
      this.mobile = null
      throw error
    })
    return this.mobile
  }

  /** The process ended or the attach failed: its panes are gone. */
  end(): void {
    if (!this.live) {
      return
    }
    this.live = false
    this.unansweredFocus = null
    this.ending.abort()
    this.asks.end()
    this.current = EMPTY_AGENT_SESSION_MOD_PANE_ROSTER
    this.hub.ended(this)
  }

  private publish(roster: AgentSessionModPaneRoster): void {
    this.current = roster
    this.hub.publish(this, roster)
  }
}
