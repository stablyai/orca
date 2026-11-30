// Claude streams a foreground forked command's own messages only after it ends, and never its
// final reply. While it runs, its tool steps come from its own transcript on this host; after its
// success is reported, that transcript's final message becomes its report. Everything here is
// optional: a miss leaves the provider's own frames in charge.

import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeTaskInvocations } from '../background-tasks/claude-task-invocations'
import {
  record,
  taskId as claudeTaskId,
  terminalClaudeTaskRunState
} from '../background-tasks/claude-background-task-frames'
import { claudeText } from '../structured/journal/claude-structured-item-translation'
import { isClaudeForkedCommandTask } from './claude-subagent-task-frames'
import {
  claudeFollowedForkReport,
  closeClaudeFollowedFork,
  watchClaudeFollowedFork,
  createClaudeFollowedFork,
  projectClaudeFollowedFork,
  readClaudeFollowedFork,
  writeClaudeForkedRows,
  type ClaudeFollowedFork,
  type ClaudeForkedCommandRoute,
  type ClaudeForkedRow
} from './claude-forked-command-follow'
import {
  CLAUDE_FORKED_FINAL_WINDOW_MS,
  claudeFollowedForkDelay,
  claudeFollowedForkSettles,
  claudeForkedNotification,
  defaultClaudeForkedTimer,
  isSameClaudeForkedStart,
  sameClaudeForkedRoute
} from './claude-forked-command-pacing'
import { ClaudeForkedParentTranscript } from './claude-forked-command-parent-transcript'

export type { ClaudeForkedCommandRoute } from './claude-forked-command-follow'

/** A fork still running after this long is no longer followed. */
const RUNNING_MAX_MS = 60 * 60 * 1000
/** A report held back by journal pressure is dropped this long after its final window. */
const HELD_REPORT_MAX_MS = 30_000
const MAX_FOLLOWED = 4

/** What the acquisition supplies; null `route` once it is not the fresh launch's current owner. */
export type ClaudeForkedCommandSource = {
  sink: StructuredAgentSessionEventSink
  route: () => ClaudeForkedCommandRoute | null
  /** The provider's own deliveries are not queued ahead of an optional write. */
  writable: () => boolean
}

export type ClaudeForkedCommandReportsDeps = ClaudeForkedCommandSource & {
  turnScope: () => AgentJournalTurnScope
  /** This run's attempt of a task its start just announced. */
  attemptOf: (taskId: string) => number
  parentOf: (taskId: string) => string | undefined
  taskInvocations: ClaudeTaskInvocations
  now?: () => number
  setTimer?: (run: () => void, ms: number) => () => void
}

export class ClaudeForkedCommandReports {
  private readonly followed = new Map<string, ClaudeFollowedFork>()
  /** Found once per acquisition and shared by every fork. */
  private readonly parent = new ClaudeForkedParentTranscript()
  /** Stops being decided; nothing is read or written meanwhile. */
  private holds = 0
  /** The one optional batch an acquisition may hold back. */
  private held: ClaudeFollowedFork | null = null
  /** Set while the held batch waits for the journal's admitted writes to settle. */
  private roomWait: (() => void) | null = null

  constructor(private readonly deps: ClaudeForkedCommandReportsDeps) {}

  /** Task frames from the provider, after the decoder and identities have read them. */
  observe(message: Record<string, unknown>): void {
    const id = message.type === 'system' ? claudeTaskId(message) : null
    if (!id) {
      return
    }
    const known = this.followed.get(id)
    if (message.subtype === 'task_started') {
      if (known && !isSameClaudeForkedStart(known, message)) {
        this.revoke(known)
      } else if (!known && !this.deps.taskInvocations.get(id)?.followed) {
        this.admit(id, message)
      }
      return
    }
    if (!known) {
      return
    }
    if (message.subtype === 'task_updated') {
      const status = record(message.patch)?.status
      if (terminalClaudeTaskRunState(status) !== null && status !== 'completed') {
        this.revoke(known)
      }
    } else if (message.subtype === 'task_notification') {
      this.notified(known, message)
    }
  }

  /** A delayed call of a followed task writes guarded, so it never reopens a settled row. */
  guardsCall(taskId: string): boolean {
    return this.deps.taskInvocations.get(taskId)?.followed === true
  }

  /** A sent Stop ends every followed read, and one task's stop ends its own. */
  revoke(target?: ClaudeFollowedFork | string): void {
    if (target === undefined) {
      for (const followed of this.followed.values()) {
        this.revoke(followed)
      }
      return
    }
    const followed = typeof target === 'string' ? this.followed.get(target) : target
    if (!followed || followed.revoked) {
      return
    }
    closeClaudeFollowedFork(followed)
    if (this.held === followed) {
      // A room wait left behind ends at its next settled write, or on dispose.
      this.held = null
      this.wakeParked()
    }
    if (this.followed.get(followed.taskId) === followed) {
      this.followed.delete(followed.taskId)
    }
  }

  /** Holds every read and write until the returned release; a revoke meanwhile still ends them. */
  hold(): () => void {
    this.holds++
    let released = false
    return () => {
      if (!released) {
        released = true
        if (--this.holds === 0) {
          this.wakeParked()
        }
      }
    }
  }

  /** Journal pressure eased: retry the held batch now. */
  retryHeld(): void {
    const held = this.held
    if (held && !held.reading) {
      this.schedule(held, 0)
    }
  }

  dispose(): void {
    this.roomWait?.()
    this.parent.dispose()
    this.revoke()
  }

  private notified(known: ClaudeFollowedFork, message: Record<string, unknown>): void {
    const current = this.deps.taskInvocations.selection(message, known.taskId)?.current === true
    const verdict = claudeForkedNotification(known, message, current)
    if (verdict === 'end') {
      this.revoke(known)
    } else if (verdict === 'drain') {
      const at = this.now()
      known.drain = { at, lastGrowth: at, uuid: claudeText(message.uuid) }
      this.schedule(known, 0)
    }
  }

  private admit(id: string, message: Record<string, unknown>): void {
    const selection = this.deps.taskInvocations.selection(message, id)
    const route = this.deps.route()
    const epoch = this.deps.sink.optionalRoom?.(0, 0)?.epoch ?? null
    if (
      !isClaudeForkedCommandTask(message) ||
      !selection?.current ||
      !selection.acceptsStart ||
      selection.invocation.excluded ||
      selection.invocation.forkedCommand !== true ||
      !route ||
      message.session_id !== route.providerSessionId ||
      !epoch ||
      !this.deps.sink.tryReviseResolvedItem ||
      this.followed.size >= MAX_FOLLOWED
    ) {
      return
    }
    const attempt = this.deps.attemptOf(id)
    const parent = this.deps.parentOf(id)
    const followed = createClaudeFollowedFork({
      taskId: id,
      startUuid: claudeText(message.uuid),
      runId: claudeText(message.run_id),
      route,
      epoch,
      turnScope: this.deps.turnScope(),
      linkage: {
        agentId: id,
        producerKind: 'agent',
        ...(parent && parent !== id ? { parentAgentId: parent } : {}),
        ...(attempt > 1 ? { attempt } : {})
      },
      startedAt: this.now()
    })
    this.followed.set(id, followed)
    selection.invocation.followed = true
    this.schedule(followed, 0)
  }

  private authorized(followed: ClaudeFollowedFork): boolean {
    const route = this.deps.route()
    return (
      !followed.revoked &&
      this.followed.get(followed.taskId) === followed &&
      sameClaudeForkedRoute(route, followed.route) &&
      this.deps.sink.optionalRoom?.(0, 0)?.epoch === followed.epoch
    )
  }

  /** `null` parks it, untimed, until a wake. */
  private schedule(followed: ClaudeFollowedFork, ms: number | null): void {
    followed.cancelTimer?.()
    followed.parked = ms === null
    if (followed.revoked || ms === null) {
      return
    }
    followed.cancelTimer = (this.deps.setTimer ?? defaultClaudeForkedTimer)(() => {
      followed.cancelTimer = undefined
      void this.pump(followed)
    }, ms)
  }

  private async pump(followed: ClaudeFollowedFork): Promise<void> {
    if (followed.revoked || followed.reading) {
      return
    }
    const deadline = followed.drain
      ? followed.drain.at + CLAUDE_FORKED_FINAL_WINDOW_MS + HELD_REPORT_MAX_MS
      : followed.startedAt + RUNNING_MAX_MS
    if (!this.authorized(followed) || this.now() > deadline) {
      this.revoke(followed)
      return
    }
    // Behind a Stop decision or another fork's batch it waits, untimed, for that to clear.
    if (this.holds > 0 || (this.held !== null && this.held !== followed)) {
      this.schedule(followed, null)
      return
    }
    const before = followed.pending?.length
    if (before !== undefined && !this.write(followed)) {
      this.blocked(followed, deadline, (followed.pending?.length ?? 0) < before)
      return
    }
    if (followed.finished) {
      this.revoke(followed)
      return
    }
    const read = await readClaudeFollowedFork(followed, (scan) =>
      this.parent.locate(followed.route, followed.taskId, scan, followed.abort.signal)
    )
    if (followed.revoked) {
      return
    }
    if (read === null) {
      this.revoke(followed)
      return
    }
    watchClaudeFollowedFork(followed, () => this.schedule(followed, 0))
    this.stage(followed, projectClaudeFollowedFork(followed, read.lines))
    if (claudeFollowedForkSettles(followed, read, this.now())) {
      followed.finished = true
      this.stage(followed, claudeFollowedForkReport(followed, true))
      followed.cursor?.close()
      followed.cursor = null
      if (!followed.pending) {
        this.revoke(followed)
        return
      }
    }
    const untilExpiry = followed.startedAt + RUNNING_MAX_MS - this.now()
    this.schedule(followed, claudeFollowedForkDelay(followed, read, untilExpiry))
  }

  /** Journal pressure: it goes on after progress; otherwise it waits for a write to settle, or for
   *  provider delivery to drain, until its deadline. */
  private blocked(followed: ClaudeFollowedFork, deadline: number, progressed: boolean): void {
    this.schedule(followed, progressed ? 0 : deadline - this.now() + 1)
    if (!progressed && !followed.revoked && this.deps.writable()) {
      this.roomWait ??= this.deps.sink.optionalRoom?.(0, 0)?.wait(this.roomFreed) ?? null
    }
  }

  private readonly roomFreed = (): void => {
    this.roomWait?.()
    this.roomWait = null
    this.retryHeld()
  }

  private wakeParked(): void {
    for (const followed of this.followed.values()) {
      if (followed.parked) {
        this.schedule(followed, 0)
      }
    }
  }

  private stage(followed: ClaudeFollowedFork, rows: readonly ClaudeForkedRow[]): void {
    if (rows.length > 0) {
      followed.pending = [...(followed.pending ?? []), ...rows]
      this.write(followed)
    }
  }

  /** Admit the held batch, rechecking ownership right before it, or keep it for a retry. */
  private write(followed: ClaudeFollowedFork): boolean {
    if (!followed.pending) {
      return true
    }
    if (!this.authorized(followed)) {
      this.revoke(followed)
      return false
    }
    // One batch is held at a time; a later one waits behind it, parked.
    if (this.held !== null && this.held !== followed) {
      return false
    }
    this.held = followed
    if (!this.deps.writable() || this.holds > 0) {
      return false
    }
    const written = writeClaudeForkedRows(this.deps.sink, followed, followed.pending)
    if (written === 'refused') {
      this.revoke(followed)
      return false
    }
    followed.pending = written < followed.pending.length ? followed.pending.slice(written) : null
    if (!followed.pending && this.held === followed) {
      this.held = null
      this.wakeParked()
    }
    return followed.pending === null
  }

  private readonly now = (): number => this.deps.now?.() ?? Date.now()
}
