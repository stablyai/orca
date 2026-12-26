import { paneAgentIdentity } from '../../../agent-hooks/server/panes/pane-agent-identity'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import {
  isPaneSleepRecord,
  type SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimeConstructionBindings } from '../../construction/runtime-construction-dependencies'

export type PaneAgentStatusSources = {
  /** The hook server's own identity reader, when this host runs one. */
  getIdentityReader(): RuntimeConstructionBindings['getPaneAgentIdentity'] | null
  allRows(): readonly AgentStatusIpcPayload[]
  /** Undefined when this host reads no hook rows. */
  hookRowsOfPane(paneKey: string): AgentStatusIpcPayload[] | undefined
  windowStatusOfPane(paneKey: string): { row: AgentStatusEntry | undefined } | undefined
}

/** Which agent a pane has and what it is doing, from hook rows, the window's rows and sleep records. */
export class PaneAgentStatuses {
  constructor(private readonly sources: PaneAgentStatusSources) {}

  readIdentity(
    paneKey: string,
    savedRecord?: SleepingAgentSessionRecord | null,
    row?: AgentStatusIpcPayload
  ) {
    const readIdentity = this.sources.getIdentityReader()
    return readIdentity
      ? readIdentity(paneKey, savedRecord)
      : paneAgentIdentity({
          paneKey,
          row: row ?? this.sources.hookRowsOfPane(paneKey)?.find((row) => row.paneKey === paneKey),
          savedRecord: savedRecord ?? undefined,
          worktreeId: savedRecord?.worktreeId
        })
  }

  /** Hook rows own the live switch command; a Done row the renderer keeps after its agent exited cannot switch (#26191). */
  windowStatus(paneKey: string): { row: AgentStatusEntry | undefined } | undefined {
    const status = this.sources.windowStatusOfPane(paneKey)
    const row = status?.row
    if (!row?.modelSwitchCommand) {
      return status
    }
    const rows = this.sources.hookRowsOfPane(paneKey)
    // A resume-only row outlives the agent, so only a status row proves it can still switch.
    return rows && !rows.some((hookRow) => hookRow.providerSessionOnly !== true)
      ? { row: { ...row, modelSwitchCommand: undefined } }
      : status
  }

  /** The agent each pane shows, from `rows` and the slept panes among `savedRecords`. */
  list(
    rows: readonly AgentStatusIpcPayload[] = this.sources.allRows(),
    savedRecords: Iterable<SleepingAgentSessionRecord> = [],
    savedSleepPaneKeys?: Set<string>
  ): AgentStatusIpcPayload[] {
    const paneKeys = new Set(rows.map((row) => row.paneKey))
    const statuses = rows.flatMap((row) => {
      if (row.structuredHost) {
        return [row]
      }
      // A live pane's resume-only row (a dismissed agent) carries identity, never status.
      if (row.providerSessionOnly) {
        return []
      }
      const identity = this.readIdentity(row.paneKey, undefined, row)
      return identity && !identity.ended ? [identity.status] : []
    })
    for (const record of savedRecords) {
      // Only a slept pane's record stands for its agent; a live or quit checkpoint is recovery,
      // never proof that an agent runs there now.
      if (paneKeys.has(record.paneKey) || !isPaneSleepRecord(record)) {
        continue
      }
      const identity = this.readIdentity(record.paneKey, record)
      if (identity && !identity.ended) {
        paneKeys.add(record.paneKey)
        savedSleepPaneKeys?.add(record.paneKey)
        statuses.push(identity.status)
      }
    }
    return statuses
  }
}
