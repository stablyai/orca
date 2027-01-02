import { randomUUID } from 'node:crypto'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { conversationAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { TerminalHandleRecord } from '../terminal/identity/terminal-handle-records'
import type { TerminalIdentitySource } from '../terminal/identity/terminal-identity-source'
import { runtimeLeafKey } from '../terminal/records/runtime-leaf-record-projection'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import {
  collectSleptMoveCandidates,
  processlessLeavesById
} from './incremental-window-graph-leaves'

type SleptLeafHandlesHost = {
  readonly identity: TerminalIdentitySource
  readonly runtimeId: string
  /** The hook status rows of one pane. */
  statusRowsOf(paneKey: string): readonly AgentStatusIpcPayload[]
  sleepRecordOf(paneKey: string): SleepingAgentSessionRecord | null
  /** The handle and stopped process the pane's saved sleep record names. */
  savedPaneOf(paneKey: string): { handle: string; ptyId: string } | null
  latestDispatchOf(
    paneKey: string
  ): ReturnType<OrchestrationDb['dispatchLookup']['getLatestDispatchForTerminal']> | undefined
  adoptFirstPty(leafKey: string, ptyId: string | null, ptyGeneration: number): boolean
  readonly lineCursors: {
    continueHandle(handle: string, ptyId: string): void
    continueSavedPane(ptyId: string, tabId: string, leafId: string): number
  }
}

type StoppedHandle = {
  readonly handle: string
  readonly record: TerminalHandleRecord
  readonly ptyId: string
}

/** An Agent-slept pane keeps its handle while it has no process, so its resume answers to the same name. */
export class SleptLeafHandles {
  private readonly identity: TerminalIdentitySource

  constructor(private readonly host: SleptLeafHandlesHost) {
    this.identity = host.identity
  }

  /** A slept pane moved to another tab keeps its name: same leaf id, still without a process. */
  carry(oldLeafKey: string, nextLeaves: ReadonlyMap<string, RuntimeLeafRecord>): boolean {
    const held = this.stoppedHandleOf(oldLeafKey)
    return (
      held !== null &&
      this.moveToSleptLeaf(
        oldLeafKey,
        held,
        processlessLeavesById(nextLeaves).get(held.record.leafId) ?? []
      )
    )
  }

  /** Incremental variant of `carry`: inspects only leaves sharing `record.leafId`. */
  carryIncremental(
    oldLeafKey: string,
    upsertedRecords: ReadonlyMap<string, RuntimeLeafRecord>,
    removedLeafKeys: ReadonlySet<string>
  ): boolean {
    const held = this.stoppedHandleOf(oldLeafKey)
    if (!held) {
      return false
    }
    const { leafId } = held.record
    const candidates = collectSleptMoveCandidates(
      oldLeafKey,
      leafId,
      this.identity.paneCandidates.leavesForId(leafId),
      this.identity.leaves,
      upsertedRecords,
      removedLeafKeys
    )
    return this.moveToSleptLeaf(oldLeafKey, held, candidates)
  }

  /** The leaf's handle when it names a process that no longer runs. */
  private stoppedHandleOf(leafKey: string): StoppedHandle | null {
    const handle = this.identity.leafHandles.get(leafKey)
    const record = handle ? this.identity.handles.get(handle) : undefined
    if (!handle || !record?.ptyId || this.identity.ptys.get(record.ptyId)?.connected === true) {
      return null
    }
    return { handle, record, ptyId: record.ptyId }
  }

  /** Moves the handle to the first other candidate whose pane Agent Sleep stopped with this process. */
  private moveToSleptLeaf(
    oldLeafKey: string,
    { handle, record, ptyId }: StoppedHandle,
    candidates: Iterable<[string, RuntimeLeafRecord]>
  ): boolean {
    for (const [leafKey, leaf] of candidates) {
      if (
        leafKey !== oldLeafKey &&
        this.isAgentSleepStop(makePaneKey(leaf.tabId, leaf.leafId), ptyId)
      ) {
        this.identity.unbindLeaf(oldLeafKey)
        this.identity.setHandle(handle, {
          ...record,
          tabId: leaf.tabId,
          worktreeId: leaf.worktreeId
        })
        this.identity.bindLeaf(leafKey, handle)
        return true
      }
    }
    return false
  }

  /** Main's hook row names the exact process Agent Sleep stopped in this pane. */
  private isAgentSleepStop(paneKey: string, ptyId: string): boolean {
    return this.agentSleepStopPtyId(paneKey) === ptyId
  }

  private agentSleepStopPtyId(paneKey: string): string | null {
    return this.agentSleepStopRow(paneKey)?.paneSleep?.ptyId ?? null
  }

  private agentSleepStopRow(paneKey: string) {
    // Only the newest row speaks for the pane: a resumed agent's own rows supersede the sleep's.
    const rows = this.host.statusRowsOf(paneKey)
    const latest = rows.reduce<(typeof rows)[number] | null>(
      (newest, row) => (!newest || row.receivedAt > newest.receivedAt ? row : newest),
      null
    )
    return latest?.paneSleep ? latest : null
  }

  /** A pane's new process keeps the handle when it is the pane's first (mobile already subscribed
   *  to it), or when Agent Sleep stopped the previous one: the handle stays on the stopped process
   *  (its output and identity still answer for the idle agent) until the resume takes it over. */
  retain(
    leaf: Pick<RuntimeLeafRecord, 'tabId' | 'leafId' | 'tailLinesTotal' | 'tailCutLineNumbers'>,
    previousPtyId: string | null,
    ptyId: string | null,
    ptyGeneration: number
  ): boolean {
    const leafKey = runtimeLeafKey(leaf.tabId, leaf.leafId)
    const handle = this.identity.leafHandles.get(leafKey)
    const sleptPtyId = handle ? this.sleptBoundPtyId(leaf, handle, previousPtyId) : null
    if (sleptPtyId) {
      return ptyId === null || ptyId === sleptPtyId ? true : this.rebind(leaf, ptyId, ptyGeneration)
    }
    const adopted = previousPtyId === null && this.host.adoptFirstPty(leafKey, ptyId, ptyGeneration)
    if (adopted && ptyId) {
      leaf.tailLinesTotal = this.host.lineCursors.continueSavedPane(ptyId, leaf.tabId, leaf.leafId)
      leaf.tailCutLineNumbers =
        this.identity.ptys.get(ptyId)?.tailCutLineNumbers ?? leaf.tailCutLineNumbers
    }
    return adopted
  }

  /** The disconnected process Agent Sleep stopped that this pane's handle still names. A finished
   *  command also leaves a processless pane, so the resume race keeps the old processless shortcut
   *  only when a sleep row, saved pane, or wake attempt still names that stopped process. */
  private sleptBoundPtyId(
    leaf: Pick<RuntimeLeafRecord, 'tabId' | 'leafId'>,
    handle: string,
    leafPtyId: string | null
  ) {
    const ptyId = this.identity.handles.get(handle)?.ptyId
    if (
      !ptyId ||
      !isTerminalLeafId(leaf.leafId) ||
      this.identity.ptys.get(ptyId)?.connected === true
    ) {
      return null
    }
    const paneKey = makePaneKey(leaf.tabId, leaf.leafId)
    if (this.isAgentSleepStop(paneKey, ptyId)) {
      return ptyId
    }
    // Resume can publish a newer status row before the graph shows the new process.
    if (leafPtyId === null && this.hasSleepResumeEvidence(paneKey, ptyId)) {
      return ptyId
    }
    return null
  }

  private hasSleepResumeEvidence(paneKey: string, ptyId: string): boolean {
    return (
      this.host.savedPaneOf(paneKey)?.ptyId === ptyId || this.host.sleepRecordOf(paneKey) !== null
    )
  }

  /** A slept pane's handle names its stopped process while the pane shows none: the pane's own, not stale. */
  isSleptBinding(handle: string, leaf: RuntimeLeafRecord): boolean {
    return (
      leaf.ptyId === null &&
      this.identity.leafHandles.get(runtimeLeafKey(leaf.tabId, leaf.leafId)) === handle &&
      this.sleptBoundPtyId(leaf, handle, null) !== null
    )
  }

  /** The resume takes over the slept handle: the stopped process's aliases go, the name moves on. */
  private rebind(
    leaf: Pick<RuntimeLeafRecord, 'tabId' | 'leafId' | 'tailLinesTotal' | 'tailCutLineNumbers'>,
    ptyId: string,
    ptyGeneration: number
  ): boolean {
    const leafKey = runtimeLeafKey(leaf.tabId, leaf.leafId)
    const handle = this.identity.leafHandles.get(leafKey)
    const record = handle ? this.identity.handles.get(handle) : null
    if (!handle || !record?.ptyId) {
      return false
    }
    // Usually counted when the spawn took the handle; the graph's copy follows the resumed count.
    this.host.lineCursors.continueHandle(handle, ptyId)
    const pty = this.identity.ptys.get(ptyId)
    leaf.tailLinesTotal = pty?.tailLinesTotal ?? leaf.tailLinesTotal
    leaf.tailCutLineNumbers = pty?.tailCutLineNumbers ?? leaf.tailCutLineNumbers
    if (this.identity.reverse.get(record.ptyId) === handle) {
      this.identity.unbindPty(record.ptyId)
    }
    if (this.identity.incarnations.get(record.ptyId)?.handle === handle) {
      this.identity.removeIncarnation(record.ptyId)
    }
    this.identity.setHandle(handle, { ...record, ptyId: null })
    return this.host.adoptFirstPty(leafKey, ptyId, ptyGeneration)
  }

  /** The handle a slept pane answers to: still bound to the exact process Agent Sleep stopped.
   *  Null when the pane runs a process or never slept. */
  handleOf(leaf: RuntimeLeafRecord): string | null {
    if (!isTerminalLeafId(leaf.leafId)) {
      return null
    }
    const leafKey = runtimeLeafKey(leaf.tabId, leaf.leafId)
    const handle = this.identity.leafHandles.get(leafKey)
    const sleptPtyId = handle ? this.sleptBoundPtyId(leaf, handle, leaf.ptyId) : null
    if (handle && sleptPtyId && (leaf.ptyId === null || leaf.ptyId === sleptPtyId)) {
      return handle
    }
    return this.restore(leaf, leafKey, makePaneKey(leaf.tabId, leaf.leafId))
  }

  /** A restart or renderer reload drops the slept handle; main's kept sleep row still marks the pane.
   *  The handle saved on its sleep record is reused so mail and worker-list still name it. */
  private restore(leaf: RuntimeLeafRecord, leafKey: string, paneKey: string): string | null {
    const current = this.identity.leafHandles.get(leafKey)
    const currentPtyId = current ? this.identity.handles.get(current)?.ptyId : null
    // The graph can lag the pane: a woken process already named is never reminted.
    if (currentPtyId && this.identity.ptys.get(currentPtyId)?.connected === true) {
      return null
    }
    const sleepRow = this.agentSleepStopRow(paneKey)
    // After a restart no sleep row is left; the saved sleep record and main's binding still name it.
    const saved = sleepRow ? null : this.host.savedPaneOf(paneKey)
    const sleptPtyId = sleepRow?.paneSleep?.ptyId ?? saved?.ptyId
    if (
      !sleptPtyId ||
      (leaf.ptyId !== null && leaf.ptyId !== sleptPtyId) ||
      this.identity.ptys.get(sleptPtyId)?.connected === true
    ) {
      return null
    }
    const handle =
      [
        sleepRow && this.recordedHandle(paneKey, sleepRow),
        saved?.handle,
        this.dispatchedHandle(paneKey, sleepRow?.paneSleep)
      ].find((kept) => kept && this.isFreeForSleptPane(kept, sleptPtyId)) ?? `term_${randomUUID()}`
    this.identity.addSynthetic(handle)
    this.identity.setHandle(handle, {
      handle,
      runtimeId: this.host.runtimeId,
      rendererGraphEpoch: this.identity.rendererGraphEpoch,
      worktreeId: leaf.worktreeId,
      tabId: leaf.tabId,
      leafId: leaf.leafId,
      ptyId: sleptPtyId,
      ptyGeneration: leaf.ptyGeneration
    })
    this.identity.bindLeaf(leafKey, handle)
    return handle
  }

  /** A listing during a reload re-issues the name for a stopped process of this pane (the latest or an
   *  earlier sleep's); a record on no live process is this pane's to reclaim. */
  private isFreeForSleptPane(handle: string, sleptPtyId: string): boolean {
    const ptyId = this.identity.handles.get(handle)?.ptyId
    return !ptyId || ptyId === sleptPtyId || this.identity.ptys.get(ptyId)?.connected !== true
  }

  /** The handle saved on the pane's sleep record, only for the conversation the sleep row stopped. */
  private recordedHandle(
    paneKey: string,
    row: Pick<AgentStatusIpcPayload, 'agentType' | 'harness' | 'providerSession'>
  ): string | undefined {
    const record = this.host.sleepRecordOf(paneKey)
    const sameConversation =
      !!record &&
      (row.agentType === undefined ||
        conversationAgentOf(row.agentType, row.harness) === record.agent) &&
      (!row.providerSession ||
        agentProviderSessionsEqual(record.agent, row.providerSession, record.providerSession))
    return sameConversation ? record.terminalHandle : undefined
  }

  /** Records the sleep kept before they carried a handle: the pane's Dispatch handle, only when that
   *  Dispatch's recorded process is the exact one Agent Sleep stopped (an older conversation's is not). */
  private dispatchedHandle(
    paneKey: string,
    stopped: { ptyId: string; incarnationId?: string } | undefined
  ): string | undefined {
    const dispatch = this.host.latestDispatchOf(paneKey)
    return stopped?.incarnationId &&
      dispatch?.process_incarnation === `${stopped.ptyId}:${stopped.incarnationId}`
      ? (dispatch.assignee_handle ?? undefined)
      : undefined
  }
}
