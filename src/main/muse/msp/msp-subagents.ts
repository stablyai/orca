// Subagents (with live child-session streaming), workflows, and background tasks for Muse MSP.

import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '#shared/agent-status/child-work/agent-status-child-work'
import type {
  AgentChildWorkEvidence,
  AgentChildWorkEvidenceHandle
} from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { normalizeChildWorkText } from '#shared/agent-status/child-work/agent-status-child-work-value-guards'
import { AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH } from '#shared/agent-status/child-work/agent-status-child-work-workflow'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { MspConnection } from './msp-connection'
import type { MspItem } from './msp-protocol'
import {
  buildMspChildWorkWorkflow,
  mapSubagentOutcome,
  sumMspTokens,
  translateSubagentChildNotification,
  type TrackedSubagent
} from './msp-subagent-stream'

const WORKFLOW_HANDLE_PREFIX = 'workflow:'

function isStaleRevision(lastRevision: number | undefined, revision: number | undefined): boolean {
  return revision !== undefined && lastRevision !== undefined && revision < lastRevision
}

function resolveSubagentLabel(item: MspItem): string {
  return (
    item.objective?.trim() ||
    item.fallbackText?.trim() ||
    item.role?.trim() ||
    item.agentPath?.trim() ||
    'Subagent'
  )
}

type TrackedWorkflow = {
  workflowRunId: string
  ended: boolean
  lastRevision?: number
}

type TrackedBackgroundTask = {
  taskId: string
  label: string
  ended: boolean
  lastRevision?: number
}

export class MuseMspSubagents {
  private readonly subagents = new Map<string, TrackedSubagent>()
  private readonly childSessionToSubagent = new Map<string, string>()
  private readonly workflows = new Map<string, TrackedWorkflow>()
  private readonly backgroundTasks = new Map<string, TrackedBackgroundTask>()

  constructor(
    private readonly connection: MspConnection,
    private readonly rootSessionId: string,
    private readonly onEvidence: (evidence: AgentChildWorkEvidence) => void
  ) {}

  get hasLiveWork(): boolean {
    for (const s of this.subagents.values()) {
      if (!s.ended) {
        return true
      }
    }
    for (const w of this.workflows.values()) {
      if (!w.ended) {
        return true
      }
    }
    for (const t of this.backgroundTasks.values()) {
      if (!t.ended) {
        return true
      }
    }
    return false
  }

  isChildSession(sessionId: string): boolean {
    return this.childSessionToSubagent.has(sessionId)
  }

  private emitEvidence(evidence: AgentChildWorkEvidence): void {
    this.onEvidence(evidence)
  }

  private getOrCreateSubagent(subagentId: string, item: MspItem): TrackedSubagent {
    let tracked = this.subagents.get(subagentId)
    if (!tracked) {
      const agentType = item.role ?? item.agentPath
      tracked = {
        subagentId,
        ...(item.parentSubagentId ? { parentSubagentId: item.parentSubagentId } : {}),
        label: resolveSubagentLabel(item),
        ...(agentType ? { agentType } : {}),
        ended: false,
        subscribed: false,
        lastTextByItem: new Map()
      }
      this.subagents.set(subagentId, tracked)
    }
    if (item.parentSubagentId && !tracked.parentSubagentId) {
      tracked.parentSubagentId = item.parentSubagentId
    }
    if (item.childSessionId && tracked.childSessionId !== item.childSessionId) {
      tracked.childSessionId = item.childSessionId
      this.childSessionToSubagent.set(item.childSessionId, subagentId)
    }
    return tracked
  }

  private mergeRosterIdentity(tracked: TrackedSubagent, item: MspItem): void {
    if (item.parentSubagentId && !tracked.parentSubagentId) {
      tracked.parentSubagentId = item.parentSubagentId
    }
    if (item.childSessionId && !tracked.childSessionId) {
      tracked.childSessionId = item.childSessionId
      this.childSessionToSubagent.set(item.childSessionId, tracked.subagentId)
    }
    if (tracked.childSessionId && !tracked.subscribed) {
      this.subscribeChildSession(tracked)
    }
  }

  /** Fold a root-session `subagent` item and subscribe to its `childSessionId` once attested. */
  handleSubagentItem(item: MspItem, at: number): ProviderTimelineEvent[] {
    const subagentId = item.subagentId ?? item.itemId
    const existing = this.subagents.get(subagentId)
    const outcome = mapSubagentOutcome(item)
    const isRoster = item.itemId === `roster:${subagentId}`
    // Async subagent/list hydration snapshots and late non-terminal updates must never revive ended work.
    if (
      existing &&
      ((!outcome && existing.ended) ||
        (isRoster && existing.ended) ||
        (!isRoster && isStaleRevision(existing.lastRevision, item.revision)))
    ) {
      return []
    }
    if (existing && isRoster && !outcome) {
      this.mergeRosterIdentity(existing, item)
      return []
    }
    const tracked = this.getOrCreateSubagent(subagentId, item)
    const handle: AgentChildWorkEvidenceHandle = { idKind: 'thread_id', id: subagentId }
    const tokens = sumMspTokens(item.usage)
    const resultText = item.result?.text ?? item.result?.summary
    const lastMessage = resultText
      ? sliceAtCodeUnitLimit(resultText, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
      : tracked.lastFinalReply

    if (!outcome) {
      if (item.revision !== undefined) {
        tracked.lastRevision = item.revision
      }
      this.emitEvidence({
        type: 'live',
        observedAt: at,
        child: {
          handle,
          kind: 'agent',
          residency: 'background',
          state: item.controlStatus === 'resultReady' ? 'idle' : 'working',
          name: tracked.label,
          ...(tracked.agentType ? { agentType: tracked.agentType } : {}),
          ...(tokens !== undefined ? { totalTokens: tokens } : {}),
          ...(tracked.parentSubagentId ? { ownerId: tracked.parentSubagentId } : {}),
          stoppable: true
        }
      })
      if (tracked.childSessionId && !tracked.subscribed) {
        this.subscribeChildSession(tracked)
      }
      return []
    }

    if (item.revision !== undefined) {
      tracked.lastRevision = item.revision
    }
    if (!tracked.ended) {
      tracked.ended = true
      tracked.lastTextByItem.clear()
      this.emitEvidence({
        type: 'ended',
        observedAt: at,
        handle,
        outcome,
        ...(tokens !== undefined ? { totalTokens: tokens } : {}),
        ...(lastMessage ? { lastMessage } : {})
      })
      if (tracked.childSessionId && tracked.subscribed) {
        tracked.subscribed = false
        void this.connection
          .request('view/unsubscribe', { sessionId: tracked.childSessionId })
          .catch(() => undefined)
      }
    }
    return []
  }

  /** Translate live notifications arriving for a subscribed subagent `childSessionId`. */
  handleChildNotification(
    childSessionId: string,
    method: string,
    params: unknown,
    at: number
  ): ProviderTimelineEvent[] {
    const subagentId = this.childSessionToSubagent.get(childSessionId)
    const tracked = subagentId ? this.subagents.get(subagentId) : undefined
    if (!tracked || tracked.ended) {
      return []
    }
    return translateSubagentChildNotification({
      rootSessionId: this.rootSessionId,
      tracked,
      method,
      params,
      at,
      onNestedSubagent: (item, time) => this.handleSubagentItem(item, time),
      emitEvidence: (evidence) => this.emitEvidence(evidence)
    })
  }

  /** Fold a root-session `workflow` item into a single run-level child-work row with embedded step progress. */
  handleWorkflowItem(item: MspItem, at: number): void {
    const runId = item.workflowRunId ?? item.itemId
    let workflow = this.workflows.get(runId)
    if (workflow && isStaleRevision(workflow.lastRevision, item.revision)) {
      return
    }
    const isNew = !workflow
    if (!workflow) {
      workflow = { workflowRunId: runId, ended: false }
      this.workflows.set(runId, workflow)
    }
    const handle: AgentChildWorkEvidenceHandle = {
      idKind: 'task_id',
      id: `${WORKFLOW_HANDLE_PREFIX}${runId}`
    }
    const workflowSnapshot = buildMspChildWorkWorkflow(item)
    const summedTokens = (item.children ?? []).reduce(
      (sum, child) => sum + (child.totalTokens ?? 0),
      0
    )
    const totalTokens = summedTokens > 0 ? summedTokens : undefined
    const name =
      normalizeChildWorkText(
        item.fallbackText?.trim() ||
          item.scriptId?.trim() ||
          item.entryId?.trim() ||
          item.declaredPhase?.trim(),
        AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH
      ) ?? 'Workflow'
    const outcome =
      item.status === 'completed'
        ? 'succeeded'
        : item.status === 'failed'
          ? 'failed'
          : item.status === 'cancelled'
            ? 'cancelled'
            : undefined

    if (!outcome) {
      if (workflow.ended) {
        return
      }
      if (item.revision !== undefined) {
        workflow.lastRevision = item.revision
      }
      this.emitEvidence({
        type: 'live',
        observedAt: at,
        child: {
          handle,
          kind: 'workflow',
          residency: 'background',
          state: 'working',
          name,
          ...(totalTokens !== undefined ? { totalTokens } : {}),
          ...(workflowSnapshot ? { workflow: workflowSnapshot } : {}),
          stoppable: item.stopAvailable !== false
        }
      })
      return
    }

    if (item.revision !== undefined) {
      workflow.lastRevision = item.revision
    }
    if (!workflow.ended) {
      if (isNew || workflowSnapshot) {
        this.emitEvidence({
          type: 'live',
          observedAt: at,
          child: {
            handle,
            kind: 'workflow',
            residency: 'background',
            state: 'working',
            name,
            ...(totalTokens !== undefined ? { totalTokens } : {}),
            ...(workflowSnapshot ? { workflow: workflowSnapshot } : {}),
            stoppable: false
          }
        })
      }
      workflow.ended = true
      const rawMessage =
        item.finalSummary?.trim() ||
        item.message?.trim() ||
        item.children?.find((child) => child.failureReason?.trim())?.failureReason?.trim()
      const lastMessage = rawMessage
        ? sliceAtCodeUnitLimit(rawMessage, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
        : undefined
      this.emitEvidence({
        type: 'ended',
        observedAt: at,
        handle,
        outcome,
        ...(totalTokens !== undefined ? { totalTokens } : {}),
        ...(lastMessage ? { lastMessage } : {})
      })
    }
  }

  /** Track a backgrounded shell / tool task (`toolCall` with `background: true`). */
  handleBackgroundToolItem(item: MspItem, at: number): void {
    if (!item.background) {
      return
    }
    // MSP `task/stop` addresses background tool calls by the toolCall item's `itemId`.
    const taskId = item.itemId
    let task = this.backgroundTasks.get(taskId)
    if (task && isStaleRevision(task.lastRevision, item.revision)) {
      return
    }
    if (!task) {
      task = {
        taskId,
        label: item.bashTitle ?? item.tool ?? 'Background task',
        ended: false
      }
      this.backgroundTasks.set(taskId, task)
    }
    const handle: AgentChildWorkEvidenceHandle = { idKind: 'task_id', id: taskId }
    const terminal =
      item.status === 'completed'
        ? 'succeeded'
        : item.status === 'failed'
          ? 'failed'
          : item.status === 'cancelled'
            ? 'cancelled'
            : undefined
    if (!terminal) {
      if (task.ended) {
        return
      }
      if (item.revision !== undefined) {
        task.lastRevision = item.revision
      }
      this.emitEvidence({
        type: 'live',
        observedAt: at,
        child: {
          handle,
          kind: 'command',
          residency: 'background',
          state: 'working',
          name: task.label,
          stoppable: true
        }
      })
    } else {
      if (item.revision !== undefined) {
        task.lastRevision = item.revision
      }
      if (!task.ended) {
        task.ended = true
        this.emitEvidence({
          type: 'ended',
          observedAt: at,
          handle,
          outcome: terminal
        })
      }
    }
  }

  async stopTasks(
    taskIds: readonly string[]
  ): Promise<{ cancelled: boolean; stillRunning?: true }> {
    let cancelled = false
    let survived = false
    const targets = taskIds.length > 0 ? taskIds : this.allLiveIds()
    for (const id of targets) {
      if (this.subagents.has(id)) {
        try {
          await this.connection.command('subagent/stop', {
            sessionId: this.rootSessionId,
            subagentId: id
          })
          cancelled = true
        } catch {
          survived = true
        }
        continue
      }
      const workflowRunId = id.startsWith(WORKFLOW_HANDLE_PREFIX)
        ? id.slice(WORKFLOW_HANDLE_PREFIX.length)
        : undefined
      if (workflowRunId && this.workflows.has(workflowRunId)) {
        try {
          await this.connection.command('workflow/cancel', {
            sessionId: this.rootSessionId,
            workflowRunId
          })
          cancelled = true
        } catch {
          survived = true
        }
        continue
      }
      if (this.backgroundTasks.has(id)) {
        try {
          await this.connection.command('task/stop', {
            sessionId: this.rootSessionId,
            taskId: id
          })
          cancelled = true
        } catch {
          survived = true
        }
      }
    }
    return { cancelled, ...(survived ? { stillRunning: true as const } : {}) }
  }

  private allLiveIds(): string[] {
    const ids: string[] = []
    for (const [id, s] of this.subagents) {
      if (!s.ended) {
        ids.push(id)
      }
    }
    for (const [runId, w] of this.workflows) {
      if (!w.ended) {
        ids.push(`${WORKFLOW_HANDLE_PREFIX}${runId}`)
      }
    }
    for (const [id, t] of this.backgroundTasks) {
      if (!t.ended) {
        ids.push(id)
      }
    }
    return ids
  }

  private subscribeChildSession(tracked: TrackedSubagent): void {
    const childSessionId = tracked.childSessionId
    if (!childSessionId || tracked.subscribed || this.connection.closed) {
      return
    }
    tracked.subscribed = true
    void this.connection.request('view/subscribe', { sessionId: childSessionId }).catch(() => {
      tracked.subscribed = false
    })
  }

  dispose(at: number): void {
    for (const tracked of this.subagents.values()) {
      if (!tracked.ended) {
        tracked.ended = true
      }
      tracked.subscribed = false
    }
    for (const workflow of this.workflows.values()) {
      workflow.ended = true
    }
    for (const task of this.backgroundTasks.values()) {
      task.ended = true
    }
    this.emitEvidence({ type: 'session-ended', observedAt: at })
  }
}
