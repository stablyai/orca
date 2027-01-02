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
import {
  claudeStreamTurnSource,
  isRootClaudeFrame,
  mergeClaudeOriginCalls,
  type ClaudeTurnOrigin
} from './claude-turn-opening'

const ANSWER_WAIT_MS = 10 * 60_000

type Launched = { launch: string | undefined; call: string | undefined }
type Pending = Launched & { merged?: true }

/** Empty when any call is unknown. */
const callsOf = (tasks: readonly Launched[]): string[] => {
  const calls = tasks.flatMap(({ call }) => (call ? [call] : []))
  return calls.length === tasks.length ? [...new Set(calls)] : []
}

/** What a user or result frame says about the pending answers. */
type AnswerFrame = {
  waiting: boolean
  notice: boolean
  run: string | null | undefined
  matched: Pending | undefined
}

/** Claude can queue a finished task's notification behind the current turn. */
export class ClaudeUnansweredResults {
  private readonly pending = new Map<string, Pending>()
  /** What launched the lines without a run id in the current reply. */
  private lines: Launched[] = []
  private reply?: ClaudeCurrentTurn
  private heardAt = 0
  private changed = false
  private published?: Set<string>

  constructor(
    private readonly turn: ClaudeOpenTurn,
    private readonly origins: ClaudeToolOriginRegistry,
    private readonly invocations: ClaudeTaskInvocations
  ) {}

  opened(turn: ClaudeCurrentTurn): void {
    this.origins.rememberTurn(turn)
    this.reply = turn
    if (!this.resumed) {
      this.lines = []
    }
  }

  /** The provider opened this turn on its own, so no send asked for it. */
  private get resumed(): boolean {
    const turn = this.reply
    return (
      turn !== undefined &&
      !turn.command &&
      turn.userItemId === claudeProviderResumedTurnTimingAnchor(turn.sessionId, turn.turnId)
    )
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
    const id = taskAliasId(frame.task_id)
    const selection = run && id ? this.invocations.selection(frame, id) : undefined
    const task = selection?.invocation
    const stopped = status === 'killed' || status === 'stopped'
    if (
      selection?.replayed ||
      task?.excluded ||
      (task?.stopRequested && task.subagent === false && stopped)
    ) {
      return
    }
    const call = taskAliasId(frame.tool_use_id) ?? task?.toolUseId ?? this.callOf(id)
    const source = claudeStreamTurnSource(frame)
    // Claude's notice of an expired Monitor omits the run id. One it stopped itself gets no notice.
    if (!run || (task?.monitor && stopped)) {
      const wasOpen = this.turn.isOpen
      this.turn.ensureOpen(frame, source, at, this.soleOrigin({ launch, call }))
      if (wasOpen && frame.subtype === 'task_notification') {
        this.turn.addOriginCalls(call ? [call] : [])
      }
      if (ending && ((!run && this.pending.size > 0) || (!wasOpen && this.turn.isOpen))) {
        this.lines.push({ launch, call })
      }
      return
    }
    const previous = this.pending.get(run)
    if (previous) {
      previous.call ??= call
      previous.launch ??= launch
    } else {
      this.pending.set(run, { launch, call })
    }
    this.heardAt = performance.now()
    this.changed = true
    this.turn.ensureOpen(frame, source, at, this.soleOrigin({ launch, call }))
  }

  private callOf = (id: string | undefined): string | undefined =>
    id ? (this.invocations.get(id)?.toolUseId ?? this.invocations.savedLaunch(id)) : undefined

  private rootsOf = (launch: string | undefined): readonly (string | undefined)[] =>
    launch ? this.origins.rootsOf(launch) : [undefined]

  private pendingRoots(): Set<string> {
    const roots = [...this.pending.values()].flatMap((task) => this.rootsOf(task.launch))
    return new Set(roots.filter((root) => root !== undefined))
  }

  private soleOrigin({ launch, call }: Launched): ClaudeTurnOrigin {
    const launches = [launch, ...[...this.pending.values()].map((task) => task.launch)]
    const [root, ...others] = new Set(launches.flatMap(this.rootsOf))
    return others.length || !root
      ? {}
      : { originTurnItemId: root, originCallIds: callsOf([{ launch, call }]) }
  }

  /** Monitor lines have no run id. Their text names the task. */
  private noteLines(content: readonly unknown[]): void {
    for (const part of content.length ? content : [undefined]) {
      const text = claudeText(claudeRecord(part)?.text)
      const task = text && readClaudeTaskNotification(text)?.taskId
      const call = this.callOf(task || undefined)
      this.lines.push({ launch: task ? this.origins.launchOf(task, call) : undefined, call })
      this.turn.addOriginCalls(call ? [call] : [])
    }
  }

  private attribute(originTurnItemId?: string, answeredTurnItemIds?: string[]): void {
    if (this.reply && this.turn.id === this.reply.turnId) {
      this.reply.originTurnItemId = originTurnItemId
      this.reply.answeredTurnItemIds = answeredTurnItemIds
      this.origins.rememberTurn(this.reply)
      this.changed ||= this.pending.size > 0
    }
  }

  observe(frame: Record<string, unknown>, at: number): void {
    if (!isRootClaudeFrame(frame)) {
      return
    }
    const waiting = this.pending.size > 0
    if (waiting) {
      this.expire()
      this.heardAt = performance.now()
    }
    const idle = claudeSessionStateEndsTurn(frame)
    if (!idle && frame.type !== 'user' && frame.type !== 'result') {
      return
    }
    const scope = this.turn.turnScope
    const own = scope.kind === 'turn' ? [scope.turnItemId] : []
    if (idle) {
      this.lines = []
      if (waiting) {
        // Prose without a result cannot confirm the run's answer or its recipient.
        if (this.resumed) {
          this.attribute(undefined, [...this.pendingRoots(), ...own])
        }
        this.pending.clear()
        this.changed = true
      }
      return
    }
    const origin = claudeRecord(frame.origin)
    const notice = origin?.kind === 'task-notification'
    const run = notice ? taskAliasId(origin.runId) : undefined
    const answer = { waiting, notice, run, matched: run ? this.pending.get(run) : undefined }
    if (frame.type === 'user') {
      this.observeUser(frame, answer)
    } else {
      this.observeResult(frame, at, own, answer)
    }
  }

  private observeUser(
    frame: Record<string, unknown>,
    { waiting, notice, matched }: AnswerFrame
  ): void {
    if (!waiting && !notice) {
      return
    }
    const content = readClaudeMessageEnvelope(frame)?.content ?? []
    // A foreground call takes its own result. A folded notification shares this turn's reply.
    if (matched) {
      matched.merged = true
      this.turn.addOriginCalls(callsOf([matched]))
    } else if (notice) {
      this.noteLines(content)
    }
    // A late background launch receipt only confirms the start.
    const receipt = claudeRecord(frame.tool_use_result)
    if (receipt?.isAsync === true || receipt?.backgroundTaskId || receipt?.taskId) {
      return
    }
    const calls = content.map((part) => claudeToolResultId(claudeRecord(part)))
    // Claude is not notified of other work it stopped itself, only of a stopped agent.
    const stoppedId = taskAliasId(receipt?.task_id)
    const stopped = stoppedId ? this.invocations.get(stoppedId) : undefined
    if (stopped?.subagent === false && stopped.toolUseId) {
      calls.push(stopped.toolUseId)
    }
    for (const [id, task] of this.pending) {
      if (task.call && calls.includes(task.call)) {
        this.pending.delete(id)
        this.changed = true
      }
    }
  }

  /** Moves the runs this result answers from the pending ones to the settled; false without any. */
  private settleAnsweredRuns(run: string | null | undefined, settled: Launched[]): boolean {
    let answered = false
    for (const [id, task] of this.pending) {
      if (id === run || task.merged) {
        settled.push(task)
        this.pending.delete(id)
        this.changed = answered = true
      }
    }
    return answered
  }

  /** The turns whose work this result answers, without the turn it ends. */
  private answeredRoots(
    settled: readonly Launched[],
    own: readonly string[]
  ): { roots: string[]; allKnown: boolean } {
    const sources = new Set(settled.flatMap((task) => this.rootsOf(task.launch)))
    if (this.turn.isOpen && this.reply?.originTurnItemId) {
      sources.add(this.reply.originTurnItemId)
    }
    // Work this turn launched is part of its own reply.
    own.forEach((id) => sources.delete(id))
    const roots = [...sources].filter((root) => root !== undefined)
    return { roots, allKnown: roots.length === sources.size }
  }

  private observeResult(
    frame: Record<string, unknown>,
    at: number,
    own: readonly string[],
    { waiting, notice, run, matched }: AnswerFrame
  ): void {
    // A zero-turn placeholder passes its notification to the next answer.
    if (matched && frame.num_turns === 0 && !claudeText(frame.result) && !frame.is_error) {
      matched.merged = true
      return
    }
    const settled: Launched[] = this.lines
    this.lines = []
    // A result can omit its run id when a Monitor line opened the reply.
    const named = matched !== undefined || (notice && !run && settled.length > 0)
    const answered = this.settleAnsweredRuns(run, settled)
    const userInput =
      frame.user_message_uuid ||
      (Array.isArray(frame.user_message_uuids) && frame.user_message_uuids.length)
    if (!waiting || (!run && !userInput && !answered)) {
      return
    }
    const { roots, allKnown } = this.answeredRoots(settled, own)
    const onlyTasks = named && !userInput && allKnown && (!this.turn.isOpen || this.resumed)
    const root = onlyTasks && roots.length === 1 ? roots[0] : undefined
    const originCallIds = settled.length ? callsOf(settled) : undefined
    // A turn kept across a restart never reached opened().
    if (originCallIds && !this.reply) {
      this.turn.addOriginCalls(originCallIds)
    }
    if (root && !this.turn.isOpen && frame.is_error === true) {
      const origin = { originTurnItemId: root, originCallIds }
      this.turn.ensureOpen(frame, claudeStreamTurnSource(frame), at, origin)
    } else if (roots.length > 0) {
      if (this.reply && originCallIds && this.turn.id === this.reply.turnId) {
        // Set before the origin, whose absence means no notice opened the turn.
        this.reply.originCallIds = this.reply.originTurnItemId
          ? mergeClaudeOriginCalls(this.reply.originCallIds, originCallIds)
          : originCallIds
      }
      // The journal origin can route prose to Slack. Only an unambiguous answer can supply it.
      this.attribute(root, root ? undefined : [...roots, ...(onlyTasks ? [] : own)])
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
    const owedTo = new Set(
      [...this.pending.values()].flatMap(({ launch, call }) =>
        this.rootsOf(launch).flatMap((root) => (root ? `${root}\n${call ?? ''}` : []))
      )
    )
    const previous = this.published
    if (
      this.pending.size &&
      previous?.size === owedTo.size &&
      [...owedTo].every((id) => previous.has(id))
    ) {
      return
    }
    this.published = this.pending.size ? owedTo : undefined
    return { owedTo: this.published }
  }
}
