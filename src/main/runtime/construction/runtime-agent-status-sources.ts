import { paneAgentIdentity } from '../../agent-hooks/server/pane-agent-identity'
import {
  isPaneSleepRecord,
  type SleepingAgentSessionRecord,
  type AgentProviderSessionMetadata
} from '../../../shared/agent-session/lifecycle/agent-session-resume'

import type {
  RuntimeConstructionBindings as HostBindings,
  RuntimeConstructionDependencies
} from './runtime-construction-dependencies'

import { OrcaRuntimeWithTerminalDrivers } from '../terminal/driver/terminal-driver-resources'

import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import { windowStatusReplicaPool } from '../session-graph/window-status-replica-pool'

export abstract class RuntimeAgentStatusSources extends OrcaRuntimeWithTerminalDrivers {
  protected getPaneAgentIdentityFn: HostBindings['getPaneAgentIdentity'] | null = null
  protected onLumoInputWaitChange: HostBindings['onLumoInputWaitChange'] | null = null

  protected bindAgentStatusSources(deps?: RuntimeConstructionDependencies): void {
    this.getPaneAgentIdentityFn = deps?.getPaneAgentIdentity ?? null
    this.onLumoInputWaitChange = deps?.onLumoInputWaitChange ?? null
  }

  readPaneAgentIdentity(
    paneKey: string,
    savedRecord?: SleepingAgentSessionRecord | null,
    row?: AgentStatusIpcPayload
  ) {
    return this.getPaneAgentIdentityFn
      ? this.getPaneAgentIdentityFn(paneKey, savedRecord)
      : paneAgentIdentity({
          paneKey,
          row:
            row ??
            this.getAgentProviderSessionRowsForPaneFn?.(paneKey).find(
              (row) => row.paneKey === paneKey
            ),
          savedRecord: savedRecord ?? undefined,
          worktreeId: savedRecord?.worktreeId
        })
  }

  /** Hook rows own the live switch command; a Done row the renderer keeps after its agent exited cannot switch (#26191). */
  protected mobileRendererStatus(
    paneKey: string
  ): { row: AgentStatusEntry | undefined } | undefined {
    const status = this.authoritativeWindowId
      ? windowStatusReplicaPool(this).get(paneKey)
      : undefined
    const row = status?.row
    if (!row?.modelSwitchCommand) {
      return status
    }
    const rows = this.getAgentProviderSessionRowsForPaneFn?.(paneKey)
    // A resume-only row outlives the agent, so only a status row proves it can still switch.
    return rows && !rows.some((hookRow) => hookRow.providerSessionOnly !== true)
      ? { row: { ...row, modelSwitchCommand: undefined } }
      : status
  }

  protected paneAgentStatuses(
    rows: readonly AgentStatusIpcPayload[] = this.getAgentProviderSessionSnapshotFn?.() ??
      this.getAgentStatusSnapshotFn?.() ??
      [],
    savedRecords: Iterable<SleepingAgentSessionRecord> = []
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
      const identity = this.readPaneAgentIdentity(row.paneKey, undefined, row)
      return identity && !identity.ended ? [identity.status] : []
    })
    for (const record of savedRecords) {
      // Only a slept pane's record stands for its agent; a live or quit checkpoint is recovery,
      // never proof that an agent runs there now.
      if (paneKeys.has(record.paneKey) || !isPaneSleepRecord(record)) {
        continue
      }
      const identity = this.readPaneAgentIdentity(record.paneKey, record)
      if (identity && !identity.ended) {
        paneKeys.add(record.paneKey)
        statuses.push(identity.status)
      }
    }
    return statuses
  }

  /** `getAgentStatusSnapshotFn`'s rows for these panes only, without copying every pane's. */
  readAgentStatusOfPanes(paneKeys: readonly string[]): AgentStatusIpcPayload[] {
    return this.paneAgentStatuses(
      paneKeys.flatMap((paneKey) => this.getAgentStatusSnapshotForPaneFn?.(paneKey) ?? [])
    )
  }

  readonly getAgentStatusSnapshotFn!: HostBindings['getAgentStatusSnapshot'] | null

  protected readonly structuredAgentStatusSinkFn!: HostBindings['structuredAgentStatusSink'] | null

  readonly readObservedAgentStatusPaneIdentityFn!: HostBindings['readObservedAgentStatusPaneIdentity']

  protected readonly getAgentProviderSessionSnapshotFn!:
    | HostBindings['getAgentProviderSessionSnapshot']
    | null

  protected readonly getAgentProviderSessionRowsForSessionFn!:
    | HostBindings['getAgentProviderSessionRowsForSession']
    | null

  getAgentRowsForProviderSession(
    agent: string,
    session: AgentProviderSessionMetadata
  ): AgentStatusIpcPayload[] {
    return this.getAgentProviderSessionRowsForSessionFn?.(agent, session) ?? []
  }

  protected readonly getAgentProviderSessionRowsForPaneFn!:
    | HostBindings['getAgentProviderSessionRowsForPane']
    | null

  /** Includes resume-identity-only provider rows. */
  getAgentProviderSessionRows(tabId?: string): AgentStatusIpcPayload[] {
    return this.getAgentProviderSessionSnapshotFn?.(tabId) ?? []
  }

  getAgentStatusRowsForPane(paneKey: string): AgentStatusIpcPayload[] {
    return this.getAgentProviderSessionRowsForPaneFn?.(paneKey) ?? []
  }
}
