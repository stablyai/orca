import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { ClaudeAgentViewBridge } from '../../../claude/agent-view/agent-view-bridge'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

/** Keeps the Claude agent-view registry in step with the panes' status rows. */
export class PaneClaudeAgentViews {
  readonly bridge = new ClaudeAgentViewBridge()

  constructor(
    private readonly rows: HookListenerState['lastStatusByPaneKey'],
    private readonly host: {
      resolvePaneKey: (paneKey: string) => string
      statusForPane: (paneKey: string) => AgentStatusIpcPayload[]
      statusHooksEnabled: () => boolean
      statusHydrationFailed: () => boolean
    }
  ) {
    this.bridge.isLive = (paneKey, sessionId) =>
      !this.host.statusHooksEnabled() ||
      (!this.agentEnded(paneKey) &&
        this.host
          .statusForPane(this.host.resolvePaneKey(paneKey))
          .some(
            (row) =>
              row.agentType === 'claude' &&
              (!row.providerSession?.id || row.providerSession.id === sessionId)
          ))
  }

  /** Restored entries count only for panes whose hydrated status still shows a live Claude. The
   *  session may lag the registry after a crash; a click still needs the session to match. */
  restore(filePath: string): Promise<void> {
    // Without hydrated status (hooks off, or the store failed to load) a missing row proves nothing.
    const unchecked =
      !this.host.statusHooksEnabled() || this.host.statusHydrationFailed() || this.rows.size === 0
    return this.bridge.restore(
      filePath,
      (view) =>
        unchecked ||
        (!this.agentEnded(view.paneKey) &&
          // The mod keeps its launch pane key; a moved pane's row lives under the alias target.
          this.host
            .statusForPane(this.host.resolvePaneKey(view.paneKey))
            .some((row) => row.agentType === 'claude'))
    )
  }

  /** A mod may stop checking in only where a click can probe its Claude process (a local pane with a
   *  recorded process; Windows records none from the .cmd fallback or a host that can't read creation times). Elsewhere it keeps the 5 s check-in and 15 s rule. */
  mayGoQuiet(body: unknown): boolean {
    const paneKey =
      body && typeof body === 'object' && 'paneKey' in body && typeof body.paneKey === 'string'
        ? body.paneKey
        : undefined
    const row = paneKey && this.rows.get(this.host.resolvePaneKey(paneKey))
    return Boolean(row && row.connectionId === null && row.agentPresence?.process)
  }

  /** A moved pane's mod keeps posting its launch pane key, so aliases of these panes count too. A view
   *  counts only while its session is the pane's live Claude; with hooks off it can't change, so none do. */
  subagentInView(paneKeys: Iterable<string>): boolean {
    const views = this.bridge.subagentViewSessions
    if (!this.host.statusHooksEnabled() || views.size === 0) {
      return false
    }
    const stable = new Set([...paneKeys].map((key) => this.host.resolvePaneKey(key)))
    for (const [viewKey, sessionId] of views) {
      if (stable.has(this.host.resolvePaneKey(viewKey)) && this.bridge.isLive(viewKey, sessionId)) {
        return true
      }
    }
    return false
  }

  private agentEnded(paneKey: string): boolean {
    return this.rows.get(this.host.resolvePaneKey(paneKey))?.agentPresence?.ended === true
  }

  /** A pane's entry goes with its status row, the row's recorded exit, or another agent taking it. */
  followRow(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined
  ): void {
    // A row moving to another pane is not its Claude ending; the mod keeps its original pane key.
    const replaced =
      before?.payload.agentType === 'claude' && after && after.payload.agentType !== 'claude'
    if (before && (!after || after.agentPresence?.ended || replaced)) {
      const sessionId = before.providerSession?.id
      const forgotten = this.bridge.forget(before.paneKey, sessionId)
      // A moved pane's entry stays under the mod's launch key: find it by session, sparing any
      // other pane still running that session (two panes can resume one conversation).
      if (!forgotten && sessionId && before.payload.agentType === 'claude') {
        this.bridge.forgetSession(
          sessionId,
          (paneKey) =>
            !this.agentEnded(paneKey) &&
            this.host
              .statusForPane(this.host.resolvePaneKey(paneKey))
              .some((row) => row.agentType === 'claude' && row.providerSession?.id === sessionId)
        )
      }
    }
  }
}
