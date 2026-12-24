import type { BackgroundTaskAnswers } from '#shared/agent-status/child-work/agent-background-work'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { readClaudeTaskNotification } from '#shared/agent-hook-listener/providers/claude/background-tasks/claude-task-notification-text'
import {
  taskAliasId,
  terminalClaudeTaskRunState
} from '../../background-tasks/claude-background-task-frames'
import type { ClaudeTaskInvocations } from '../../background-tasks/claude-task-invocations'
import type { ClaudeToolOriginRegistry } from '../../subagents/claude-tool-origin-registry'
import {
  claudeRecord,
  claudeText,
  claudeToolResultId,
  readClaudeMessageEnvelope
} from '../journal/claude-structured-item-translation'
import type { ClaudeOpenTurn } from './claude-open-turn'
import { claudeSessionStateEndsTurn } from './claude-session-state-turn-over'
import {
  claudeProviderResumedTurnTimingAnchor,
  type ClaudeCurrentTurn
} from './claude-turn-lifecycle-item'
import { claudeStreamTurnSource, isRootClaudeFrame } from './claude-turn-opening'

const ANSWER_WAIT_MS = 10 * 60_000

type Pending = {
  launch: string | undefined
  call: string | undefined
  merged?: true
}

/** Claude can queue a finished task's notification behind the current turn. */
export class ClaudeUnansweredResults {
  private readonly pending = new Map<string, Pending>()
  private resumed?: ClaudeCurrentTurn
  private heardAt = 0
  private changed = false
  private unattributedFor?: Set<string>
  private published?: Set<string>

  constructor(
    private readonly turn: ClaudeOpenTurn,
    private readonly origins: ClaudeToolOriginRegistry,
    private readonly invocations: ClaudeTaskInvocations
  ) {}

  opened(turn: ClaudeCurrentTurn): void {
    this.origins.rememberTurn(turn)
    this.resumed =
      !turn.command &&
      turn.userItemId === claudeProviderResumedTurnTimingAnchor(turn.sessionId, turn.turnId)
        ? turn
        : undefined
  }

  openOutputTurn = (frame: Record<string, unknown>, at: number, launch?: string): void => {
    if (
      !isRootClaudeFrame(frame) ||
      frame.reason === 'worker_restart' ||
      frame.reason === 'unfinished_at_resume'
    ) {
      return
    }
    const status =
      frame.subtype === 'task_updated' ? claudeRecord(frame.patch)?.status : frame.status
    const ending =
      frame.subtype === 'task_notification' ||
      (frame.subtype === 'task_updated' && terminalClaudeTaskRunState(status) !== null)
    const run = ending && taskAliasId(frame.run_id)
    const root = launch && this.origins.rootOf(launch)
    if (!run) {
      // An untagged notification cannot claim a different task's queued reply.
      const origin = this.soleOrigin(root)
      this.turn.ensureOpen(frame, claudeStreamTurnSource(frame), at, origin)
      if (
        ending &&
        this.pending.size > 0 &&
        (!origin || origin !== this.resumed?.originTurnItemId)
      ) {
        this.setReplyOrigin(undefined)
      }
      return
    }
    const id = taskAliasId(frame.task_id)
    const selection = id ? this.invocations.selection(frame, id) : undefined
    const task = selection?.invocation
    if (
      selection?.replayed ||
      task?.excluded ||
      (task?.stopRequested &&
        task.subagent === false &&
        (status === 'killed' || status === 'stopped'))
    ) {
      return
    }
    const call = taskAliasId(frame.tool_use_id) ?? task?.toolUseId
    const previous = this.pending.get(run)
    if (previous) {
      previous.call ??= call
      previous.launch ??= launch
    } else {
      this.pending.set(run, { launch, call })
    }
    this.heardAt = performance.now()
    this.changed = true
    this.turn.ensureOpen(frame, claudeStreamTurnSource(frame), at, this.soleOrigin(root))
  }

  private soleOrigin(root: string | undefined): string | undefined {
    return [...this.pending.values()].every((task) => this.rootOf(task) === root) ? root : undefined
  }

  private rootOf(task: Pending): string | undefined {
    return task.launch && this.origins.rootOf(task.launch)
  }

  /** Monitor lines have no run id. Their text names the task. */
  private sharesReplyOrigin(content: readonly unknown[]): boolean {
    const scope = this.turn.turnScope
    return (
      content.length > 0 &&
      content.every((part) => {
        const text = claudeText(claudeRecord(part)?.text)
        const task = text && readClaudeTaskNotification(text)?.taskId
        const launch = task && this.origins.launchOf(task, this.invocations.get(task)?.toolUseId)
        const root = launch && this.origins.rootOf(launch)
        return (
          root &&
          ((scope.kind === 'turn' && root === scope.turnItemId) ||
            root === (this.resumed?.originTurnItemId ?? this.soleOrigin(root)))
        )
      })
    )
  }

  private setReplyOrigin(root: string | undefined): void {
    if (this.resumed && this.turn.id === this.resumed.turnId) {
      this.resumed.originTurnItemId = root
      this.origins.rememberTurn(this.resumed)
      this.changed ||= this.pending.size > 0
      this.resumed = undefined
    }
  }

  observe(frame: Record<string, unknown>, at: number): void {
    if (this.pending.size === 0 || !isRootClaudeFrame(frame)) {
      return
    }
    this.expire()
    this.heardAt = performance.now()
    if (claudeSessionStateEndsTurn(frame)) {
      // Prose without a result cannot confirm the run's answer or its recipient.
      const scope = this.turn.turnScope
      if (scope.kind === 'turn' && scope.turnItemId === this.turn.userItemId) {
        this.unattributedFor = this.published
      }
      this.setReplyOrigin(undefined)
      this.pending.clear()
      this.changed = true
    }
    if (frame.type !== 'user' && frame.type !== 'result') {
      return
    }
    const origin = claudeRecord(frame.origin)
    const run = origin?.kind === 'task-notification' ? taskAliasId(origin.runId) : undefined
    const matched = run ? this.pending.get(run) : undefined
    if (frame.type === 'user') {
      const content = readClaudeMessageEnvelope(frame)?.content ?? []
      // A foreground call takes its own result. A folded notification shares this turn's reply.
      if (matched) {
        matched.merged = true
      } else if (origin?.kind === 'task-notification' && !this.sharesReplyOrigin(content)) {
        this.setReplyOrigin(undefined)
      }
      // A late background launch receipt only confirms the start.
      const receipt = claudeRecord(frame.tool_use_result)
      if (receipt?.isAsync === true || receipt?.backgroundTaskId || receipt?.taskId) {
        return
      }
      const calls = content.map((part) => claudeToolResultId(claudeRecord(part)))
      for (const [id, task] of this.pending) {
        if (task.call && calls.includes(task.call)) {
          this.pending.delete(id)
          this.changed = true
        }
      }
      return
    }
    // A zero-turn placeholder passes its notification to the next answer.
    if (matched && frame.num_turns === 0 && !claudeText(frame.result) && !frame.is_error) {
      matched.merged = true
      return
    }
    const roots = new Set<string | undefined>()
    for (const [id, task] of this.pending) {
      if (id === run || task.merged) {
        roots.add(this.rootOf(task))
        this.pending.delete(id)
        this.changed = true
      }
    }
    // The journal origin can route prose to Slack. Only an unambiguous answer can supply it.
    const userInput =
      frame.user_message_uuid ||
      (Array.isArray(frame.user_message_uuids) && frame.user_message_uuids.length)
    if (!run && !userInput && !roots.size) {
      return
    }
    const scope = this.turn.turnScope
    if (scope.kind === 'turn') {
      // Work this turn launched is part of its own reply.
      roots.delete(scope.turnItemId)
    }
    const [candidate] = roots
    const prior = this.turn.isOpen && this.resumed?.originTurnItemId
    const root =
      matched && roots.size === 1 && !userInput && (!prior || prior === candidate)
        ? candidate
        : undefined
    // A mixed answer cannot be sent to a bot, and earlier prose cannot stand in for it.
    if (scope.kind === 'turn' && (!root || !this.resumed)) {
      for (const id of roots) {
        if (id) {
          this.unattributedFor ??= new Set()
          this.unattributedFor.add(id)
        }
      }
    }
    if (root && !this.turn.isOpen && frame.is_error === true) {
      this.turn.ensureOpen(frame, claudeStreamTurnSource(frame), at, root)
    } else {
      this.setReplyOrigin(root)
    }
  }

  get expiry(): number | undefined {
    return this.pending.size && !this.turn.isOpen ? this.heardAt + ANSWER_WAIT_MS : undefined
  }

  private expire(): void {
    const deadline = this.expiry
    if (deadline !== undefined && performance.now() >= deadline) {
      this.pending.clear()
      this.changed = true
    }
  }

  takeChange(evidence: readonly AgentChildWorkEvidence[]): BackgroundTaskAnswers | undefined {
    if (!this.changed && !this.published) {
      return
    }
    this.expire()
    if (this.pending.size > 0 && evidence.some((edge) => edge.type === 'session-ended')) {
      this.pending.clear()
      const interruptedFor = this.published
      this.changed = false
      this.published = undefined
      return { interruptedFor }
    }
    if (!this.changed) {
      return
    }
    this.changed = false
    const unattributedFor = this.unattributedFor
    this.unattributedFor = undefined
    const owedTo = new Set<string>()
    for (const task of this.pending.values()) {
      const root = this.rootOf(task)
      if (root) {
        owedTo.add(root)
      }
    }
    const previous = this.published
    if (
      !unattributedFor &&
      this.pending.size &&
      previous?.size === owedTo.size &&
      [...owedTo].every((id) => previous.has(id))
    ) {
      return
    }
    this.published = this.pending.size ? owedTo : undefined
    return { owedTo: this.published, unattributedFor }
  }
}
