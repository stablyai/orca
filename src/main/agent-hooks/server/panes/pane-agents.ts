import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import type { AgentExits } from '../exits/agent-exits'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import type { ProgramStatusFacetStore } from '../program-status/facet-store'
import { cliWriterTopology } from '../rows/cli-writer-topology'
import type { HookStatusRows } from '../rows/hook-status-rows'
import { toAgentStatusIpcPayload } from '../rows/status-ipc-payload'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { HookServerRun } from '../transport/hook-server-run'
import { type PaneAgentIdentity, paneAgentIdentity } from './pane-agent-identity'
import type { PaneKeyAliases } from './pane-key-aliases'
import type { TerminalPaneHost } from './terminal-pane-host'

/** Which agent each pane holds, and whether that agent must keep its row. */
export class PaneAgents {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      tmuxStatus: Pick<TmuxPaneStatus, 'selectedStatus'>
      facets: Pick<ProgramStatusFacetStore, 'stitch'>
      exits: Pick<AgentExits, 'of'>
      terminals: Pick<TerminalPaneHost, 'lifecycle' | 'isStopping'>
      run: Pick<HookServerRun, 'statusHooksEnabled'>
    }
  ) {}

  /** Which agent conversation this pane holds; see paneAgentIdentity. A null `savedRecord` was
   *  already read and found absent, so it isn't read again. */
  identityOf(
    paneKey: string,
    passedRecord?: SleepingAgentSessionRecord | null,
    worktreeId = passedRecord?.worktreeId
  ): PaneAgentIdentity | null {
    let savedRecord = passedRecord ?? undefined
    const resolved = this.parts.aliases.resolve(paneKey)
    const reported = this.parts.rows.get(resolved)
    const row = reported ?? this.parts.tmuxStatus.selectedStatus(resolved)
    if (!row && passedRecord === undefined) {
      savedRecord = this.parts.terminals.lifecycle?.readSavedRecord?.(resolved)
    }
    worktreeId ??= savedRecord?.worktreeId
    const exit = this.parts.exits.of(paneKey)
    const identity = paneAgentIdentity({
      paneKey: resolved,
      ...(row ? { row: toAgentStatusIpcPayload(this.parts.facets.stitch(row)) } : {}),
      ...(savedRecord ? { savedRecord } : {}),
      ...(worktreeId ? { worktreeId } : {}),
      ...(exit ? { exitedAt: exit.at } : {}),
      // A crash can save the ended row before its exit; the row then answers alone.
      exitKeptResume: exit ? exit.resumeKept === true : row?.agentPresence?.resumeKept === true,
      ended: row?.agentPresence?.ended === true
    })
    const presence = row?.connectionId === null ? row.agentPresence : undefined
    const running = presence?.process && !presence.ended
    return identity
      ? {
          ...identity,
          ...(running && presence.suspended ? { suspended: true as const } : {}),
          ...(this.parts.run.statusHooksEnabled &&
          running &&
          !presence.suspended &&
          presence.sessionOwner &&
          presence.agent === row?.payload.agentType &&
          !identity.ended &&
          !identity.status.paneSleep &&
          !identity.status.restoredUnconfirmed
            ? { sessionOwner: presence.process }
            : {}),
          // A shared host's conversation never leaves a saved record, so one is the pane's.
          executionHost: row ? (reported ? cliWriterTopology(row) : 'shared') : 'pane-owned',
          ...(row?.attachedFrom ? { attachedClient: true as const } : {})
        }
      : null
  }

  /** A stopping pane's agent keeps its row for the sleep gate, whatever shape it rests in. */
  preservesStoppingAgent(paneKey: string): boolean {
    // A saved record never rests in sleep, so only a stopping pane reads one.
    const stopping = this.parts.terminals.isStopping(paneKey)
    const identity = this.identityOf(paneKey, stopping ? undefined : null)
    return (
      identity !== null && !identity.ended && (identity.status.paneSleep !== undefined || stopping)
    )
  }

  /** A sleeping agent's row changes only for a new owner or run; one being stopped refuses a mere
   *  session boundary. */
  keepsStoppedRow(
    previous: EnrichedAgentHookEventPayload,
    payload: AgentHookEventPayload,
    acquired: boolean | undefined,
    newRun: boolean
  ): boolean {
    if (acquired || !sameAgentStatusTerminalOwner(previous, payload)) {
      return false
    }
    if (previous.paneSleep && !newRun && previous.payload.agentType === payload.payload.agentType) {
      return true
    }
    return payload.payload.sessionBoundary === true && this.preservesStoppingAgent(previous.paneKey)
  }

  hasVerifiableProcess(paneKey: string): boolean {
    const presence = this.parts.rows.get(this.parts.aliases.resolve(paneKey))?.agentPresence
    return presence?.process !== undefined && !presence.ended
  }
}
