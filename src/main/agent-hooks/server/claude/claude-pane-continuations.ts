import { ClaudeSessionContinuationTracker } from '#shared/agent-hook-listener/claude-session-continuation'
import { endedPresenceOf } from '../exits/agent-exit-evidence'
import type { AgentExits } from '../exits/agent-exits'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import type { TerminalPaneHost } from '../panes/terminal-pane-host'
import type { HookStatusRows } from '../rows/hook-status-rows'
import { retainedProviderSessionRow } from '../rows/retained-provider-session-row'
import { type EnrichedAgentHookEventPayload, isServerRow } from '../rows/status-row-types'
import type { HookServerRun } from '../transport/hook-server-run'
import {
  claudeAttachRequest,
  findAttachedClaudeSession,
  followPaneClaudeContinuation
} from './claude-continuation'

type Row = EnrichedAgentHookEventPayload | null | undefined

/** Follows a pane's Claude to the session it continued as, which no hook of the pane names. */
export class ClaudePaneContinuations {
  private readonly tracker = new ClaudeSessionContinuationTracker()

  constructor(
    private readonly parts: {
      rows: HookStatusRows
      run: Pick<HookServerRun, 'hooksFence'>
      terminals: Pick<TerminalPaneHost, 'lifecycle'>
      exits: Pick<AgentExits, 'forget'>
      apply: AgentStatusApplier['apply']
    }
  ) {}

  /** Drops every read in flight. */
  cancelAll(): void {
    this.tracker.requests.clear()
  }

  follow(paneKey: string, current: () => boolean): Promise<void> {
    return followPaneClaudeContinuation(
      this.tracker,
      this.parts.rows.state.lastStatusByPaneKey,
      paneKey,
      current,
      (event) => this.parts.apply(event, { origin: 'process' })
    )
  }

  beforeCommit(before: Row, after: Row): void {
    if (before && before !== after) {
      this.tracker.requests.cancel(before.paneKey)
    }
  }

  afterCommit(before: Row, after: Row): void {
    // An attached Claude reports by OSC 7501 alone, over the row that kept the pane's session.
    const unattached = before?.providerSessionOnly
      ? before
      : before?.attachedFrom && !before.providerSession
        ? retainedProviderSessionRow(before)
        : null
    if (before && (!after || after.providerSessionOnly)) {
      this.tracker.requests.cancel(claudeAttachRequest(before.paneKey))
    } else if (
      unattached?.connectionId === null &&
      unattached.payload.agentType === 'claude' &&
      after?.payload.agentType === 'claude' &&
      after.observation?.origin === 'osc'
    ) {
      void this.followAttach(unattached)
    }
  }

  private async followAttach(previous: EnrichedAgentHookEventPayload): Promise<void> {
    const { paneKey } = previous
    const providerSession = await findAttachedClaudeSession(
      this.tracker,
      this.parts.rows.state.lastStatusByPaneKey,
      previous,
      this.parts.run.hooksFence(),
      async (key) =>
        (await this.parts.terminals.lifecycle?.readForegroundCommandLine?.(key, 'claude')) ?? null
    )
    const row = this.parts.rows.get(paneKey)
    // A row naming another session heard from its own Claude meanwhile.
    const sessionId = row?.providerSession?.id ?? previous.providerSession?.id
    if (
      !providerSession ||
      !row ||
      !isServerRow(row) ||
      row.providerSessionOnly ||
      row.payload.agentType !== 'claude' ||
      row.connectionId !== null ||
      sessionId !== previous.providerSession?.id
    ) {
      return
    }
    // A `done` report leaves the row marked ended by the previous client; this one runs.
    const { agentPresence, ...unowned } = row
    const ended = agentPresence?.ended === true
    // The earlier session lives on in the job, so its own end keeps no resume for the pane.
    this.parts.exits.forget(paneKey)
    const { resumeKept: _kept, ...endedPresence } = endedPresenceOf(previous)
    this.parts.apply(
      {
        ...(ended ? unowned : row),
        providerSession,
        // Claude's daemon runs the job; this pane only shows it until its client ends.
        executionHost: 'shared',
        attachedFrom: {
          providerSession: previous.providerSession,
          agentPresence: endedPresence
        },
        isReplay: true,
        hookEventName: undefined,
        hasExplicitPrompt: undefined
      },
      { origin: 'osc', mutationBefore: row, replacesEndedAgent: ended }
    )
  }
}
