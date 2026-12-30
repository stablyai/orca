import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { isClaudeLeadAwaitingWatchedShell } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import { ClaudeHelperKillPoller } from '#shared/agent-hook-listener/providers/claude/transcripts/claude-helper-kill-poller'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import type { IncomingAgentHookEvent } from '../ingest/incoming-hook-event'
import type { LocalHookAdmission } from '../ingest/local-hook-admission'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusPublisher } from '../rows/status-publisher'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { HookServerRun } from '../transport/hook-server-run'

type Row = EnrichedAgentHookEventPayload | null | undefined

/** Notices Claude helpers killed without a hook, by polling the transcript behind each local hook's row. */
export class ClaudeHelperKills {
  /** The local Claude hook now being applied; the row it commits starts a poll. */
  private applying?: { accepted: boolean; receivedAt?: number }
  private readonly poller: ClaudeHelperKillPoller

  constructor(
    private readonly parts: {
      rows: HookStatusRows
      publisher: Pick<StatusPublisher, 'publishIdentity'>
      localHooks: Pick<LocalHookAdmission, 'accepts'>
      run: Pick<HookServerRun, 'isListening' | 'statusHooksEnabled'>
      ownerLoaded: () => boolean
      restate: AgentStatusApplier['restate']
      renewEvidence: (row: EnrichedAgentHookEventPayload) => void
    }
  ) {
    this.poller = new ClaudeHelperKillPoller(parts.rows.state, {
      current: (paneKey) => {
        const row = parts.rows.get(paneKey)
        return row && this.accepts(row) ? row : undefined
      },
      publish: (event) => parts.restate(event),
      listening: () => parts.run.isListening && parts.run.statusHooksEnabled && parts.ownerLoaded(),
      stillAwaitingShells: (row) => this.renewWatchedHold(row),
      readabilityChanged: (paneKey) => {
        const row = parts.rows.get(paneKey)
        if (row) {
          this.restateShellEndWatch(row)
        }
      }
    })
  }

  private accepts(row: AgentHookEventPayload): boolean {
    const body = { payload: { transcript_path: row.providerSession?.transcriptPath } }
    return this.parts.localHooks.accepts('claude', body, row.paneKey)
  }

  /** States `shellEndWatched` from the poll behind the row, whatever its reporter claimed. */
  withShellEndWatch<T extends AgentHookEventPayload>(row: T): T {
    const { mainAgent } = row.payload
    if (!mainAgent) {
      return row
    }
    const watched = this.poller.watchesShellEnd(row) && this.accepts(row)
    if (watched === (mainAgent.shellEndWatched === true)) {
      return row
    }
    const { shellEndWatched: _claimed, ...observed } = mainAgent
    return {
      ...row,
      payload: {
        ...row.payload,
        mainAgent: watched ? { ...observed, shellEndWatched: true as const } : observed
      }
    }
  }

  /** A paired client ages a mirrored row by when its evidence last changed, so while this poll still sees
   *  the shell running, the hold's evidence is renewed every half lease; if this host goes away, it ages out. */
  private renewWatchedHold(anchor: AgentHookEventPayload): void {
    const row = this.parts.rows.get(anchor.paneKey)
    if (
      row &&
      isClaudeLeadAwaitingWatchedShell(row.payload) &&
      Date.now() - (row.evidenceObservedAt ?? row.receivedAt) >= AGENT_STATUS_STALE_AFTER_MS / 2
    ) {
      this.parts.renewEvidence(row)
    }
  }

  /** What may be polled changed: rows follow, and their status and clocks stay. */
  restateShellEndWatches(): void {
    for (const [, row] of this.parts.rows.entries()) {
      this.restateShellEndWatch(row)
    }
  }

  private restateShellEndWatch(row: EnrichedAgentHookEventPayload): void {
    const next = this.withShellEndWatch(row)
    if (next !== row && this.parts.rows.write(next)) {
      this.parts.publisher.publishIdentity(next)
    }
  }

  /** Runs `apply` for one local hook; `accept` tells it that status took the hook. */
  whileApplying<T>(
    incoming: IncomingAgentHookEvent,
    receivedAt: number | undefined,
    apply: (accept: () => void) => T
  ): T {
    const previous = this.applying
    const context = { accepted: false, receivedAt }
    const isLocalClaude = incoming.payload.agentType === 'claude' && incoming.connectionId === null
    this.applying = isLocalClaude ? context : undefined
    try {
      return apply(() => {
        context.accepted = true
      })
    } finally {
      this.applying = previous
    }
  }

  followCommit(before: Row, after: Row): void {
    const hook = this.applying
    // Held/restated rows retain their stamp; only a newly admitted typed hook owns observation.
    if (hook?.accepted) {
      hook.accepted = false
      if (after?.observation?.origin === 'hook' && after.observation !== before?.observation) {
        this.poller.schedule(after, hook.receivedAt)
      }
    } else if (after) {
      // An inferred turn end leaves the lead idle without a hook.
      this.poller.resume(after.paneKey)
    }
  }

  activate(): void {
    this.poller.activate()
    this.restateShellEndWatches()
  }

  clear(paneKey: string): void {
    this.poller.clear(paneKey)
  }

  clearAll(): void {
    this.poller.clearAll()
  }

  move(...args: Parameters<ClaudeHelperKillPoller['move']>): void {
    this.poller.move(...args)
  }
}
