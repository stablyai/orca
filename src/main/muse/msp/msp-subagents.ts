// Subagents (with live child-session streaming), workflows, and background tasks for Muse MSP.

import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '#shared/agent-status/child-work/agent-status-child-work'
import type {
  AgentChildWorkEvidence,
  AgentChildWorkEvidenceHandle
} from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { MspConnection } from './msp-connection'
import type { MspItem } from './msp-protocol'
import {
  mapSubagentOutcome,
  mapWorkflowChildOutcome,
  sumMspTokens,
  translateSubagentChildNotification,
  type TrackedSubagent
} from './msp-subagent-stream'

type TrackedWorkflow = {
  workflowRunId: string
  ended: boolean
  children: Map<string, { ended: boolean }>
}

type TrackedBackgroundTask = {
  taskId: string
  label: string
  ended: boolean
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

  /** Fold a root-session `subagent` item and subscribe to its `childSessionId` once attested. */
  handleSubagentItem(item: MspItem, at: number): ProviderTimelineEvent[] {
    const subagentId = item.subagentId ?? item.itemId
    const label =
      item.objective?.trim() ||
      item.fallbackText?.trim() ||
      item.role?.trim() ||
      item.agentPath?.trim() ||
      'Subagent'
    let tracked = this.subagents.get(subagentId)
    const isNew = !tracked
    if (!tracked) {
      tracked = {
        subagentId,
        ...(item.parentSubagentId ? { parentSubagentId: item.parentSubagentId } : {}),
        label,
        ...(item.role || item.agentPath ? { agentType: item.role ?? item.agentPath } : {}),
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

    const handle: AgentChildWorkEvidenceHandle = {
      idKind: 'thread_id',
      id: subagentId
    }
    const tokens = sumMspTokens(item.usage)
    const outcome = mapSubagentOutcome(item)
    const resultText = item.result?.text ?? item.result?.summary
    const lastMessage = resultText
      ? sliceAtCodeUnitLimit(resultText, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
      : tracked.lastFinalReply

    if (!outcome) {
      const restarted = tracked.ended && !isNew
      tracked.ended = false
      this.emitEvidence({
        type: 'live',
        observedAt: at,
        ...(restarted ? { restart: true as const } : {}),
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
    if (!tracked) {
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

  /** Fold a root-session `workflow` item and its child attempts into child-work evidence. */
  handleWorkflowItem(item: MspItem, at: number): void {
    const runId = item.workflowRunId ?? item.itemId
    let workflow = this.workflows.get(runId)
    if (!workflow) {
      workflow = { workflowRunId: runId, ended: false, children: new Map() }
      this.workflows.set(runId, workflow)
    }
    for (const child of item.children ?? []) {
      const id = `workflow:${runId}:${child.childId}:${child.attempt}`
      const handle: AgentChildWorkEvidenceHandle = { idKind: 'task_id', id }
      const state = workflow.children.get(id) ?? { ended: false }
      workflow.children.set(id, state)
      const outcome = mapWorkflowChildOutcome(child)
      if (!outcome) {
        this.emitEvidence({
          type: 'live',
          observedAt: at,
          child: {
            handle,
            kind: 'workflow',
            residency: 'background',
            state: 'working',
            name: child.label ?? child.childId,
            ...(child.modelId ? { model: child.modelId } : {}),
            ...(child.totalTokens !== undefined ? { totalTokens: child.totalTokens } : {}),
            stoppable: true
          }
        })
      } else if (!state.ended) {
        state.ended = true
        this.emitEvidence({
          type: 'ended',
          observedAt: at,
          handle,
          outcome,
          ...(child.totalTokens !== undefined ? { totalTokens: child.totalTokens } : {}),
          ...(child.failureReason ? { lastMessage: child.failureReason } : {})
        })
      }
    }
    if (item.status === 'completed' || item.status === 'failed' || item.status === 'cancelled') {
      workflow.ended = true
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
    } else if (!task.ended) {
      task.ended = true
      this.emitEvidence({
        type: 'ended',
        observedAt: at,
        handle,
        outcome: terminal
      })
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
      const workflowPrefix = id.startsWith('workflow:') ? id.split(':')[1] : undefined
      if (workflowPrefix && this.workflows.has(workflowPrefix)) {
        try {
          await this.connection.command('workflow/cancel', {
            sessionId: this.rootSessionId,
            workflowRunId: workflowPrefix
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
        ids.push(`workflow:${runId}`)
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
