import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  type PaneAgentIdentities,
  publishedOrcaSessionId
} from '../../identity/pane-agent-identities'
import type { ProgramStatusFacetStore } from '../program-status/facet-store'
import type { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import type { CanonicalStatusRows } from './canonical-status-rows'
import { combinedAgentStatusEntries } from './combined-agent-status-entries'
import type { HookStatusRows } from './hook-status-rows'
import { toAgentStatusIpcPayload } from './status-ipc-payload'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import type { TerminalHandlePanes } from './terminal-handle-panes'

/** What readers see of the panes' status: hook rows and canonical (structured, tmux) rows together. */
export class StatusReads {
  constructor(
    private readonly rows: HookStatusRows,
    private readonly canonicalStatus: CanonicalStatusRows,
    private readonly facets: Pick<ProgramStatusFacetStore, 'stitch'>,
    private readonly waitReasons: Pick<PaneWaitReasons, 'stitch'>,
    private readonly agentIdentities: Pick<PaneAgentIdentities, 'canonicalIdentity'>,
    private readonly terminalHandles: Pick<TerminalHandlePanes, 'paneKeyOf'>
  ) {}

  entries(paneKey?: string): EnrichedAgentHookEventPayload[] {
    return combinedAgentStatusEntries(
      {
        state: this.rows.state,
        programStatusFacets: this.facets,
        waitReasons: this.waitReasons,
        canonicalIdentity: (key) => this.agentIdentities.canonicalIdentity(key),
        canonicalStatus: this.canonicalStatus
      },
      paneKey
    )
  }

  snapshot(options?: { excludeEndedProviderSessions?: boolean }): AgentStatusIpcPayload[] {
    const entries = options?.excludeEndedProviderSessions
      ? this.entries().filter((entry) => !(entry.providerSessionOnly && entry.agentPresence?.ended))
      : this.entries()
    return entries.map(toAgentStatusIpcPayload)
  }

  forPane(paneKey: string): AgentStatusIpcPayload[] {
    const row = this.rows.get(paneKey)
    if (row) {
      return [toAgentStatusIpcPayload(this.waitReasons.stitch(this.facets.stitch(row)))]
    }
    const rows: AgentStatusIpcPayload[] = []
    for (const [subjectKey, subject] of this.canonicalStatus.subjectsByPane.get(paneKey) ?? []) {
      const status = this.canonicalStatus.store.getParent(subject)?.status
      const identity = status?.structuredHost
        ? undefined
        : this.agentIdentities.canonicalIdentity(subjectKey)
      if (status) {
        const orcaSessionId = publishedOrcaSessionId(identity)
        rows.push(orcaSessionId !== undefined ? { ...status, orcaSessionId } : status)
      }
    }
    return rows
  }

  forPaneOrHandle(paneKey: string, terminalHandle?: string | null): AgentStatusIpcPayload[] {
    const handlePaneKey = terminalHandle
      ? this.terminalHandles.paneKeyOf(terminalHandle)
      : undefined
    const entries =
      !handlePaneKey || handlePaneKey === paneKey
        ? this.entries(paneKey)
        : [paneKey, handlePaneKey].flatMap((key) => this.entries(key))
    return entries.length === 0 ? [] : entries.map(toAgentStatusIpcPayload)
  }

  publicRowsForPane(paneKey: string, terminalHandle?: string | null): AgentStatusIpcPayload[] {
    const rows = this.forPaneOrHandle(paneKey, terminalHandle)
    return rows.length === 0 ? rows : rows.filter((row) => row.providerSessionOnly !== true)
  }

  /** The lead's full final reply for the finished turn `leadTurnKey` names, when this runtime admitted one. */
  acceptedReply(paneKey: string, leadTurnKey: number): string | undefined {
    const row = this.rows.get(paneKey)
    return row?.acceptedReply?.leadTurnKey === leadTurnKey ? row.acceptedReply.text : undefined
  }

  replayTo(listener: (payload: EnrichedAgentHookEventPayload) => void): void {
    // One failing replay subscriber must not starve other panes.
    for (const payload of this.entries()) {
      try {
        listener({ ...payload, isReplay: true })
      } catch (err) {
        console.error('[agent-hooks] replay listener threw', err)
      }
    }
  }
}
