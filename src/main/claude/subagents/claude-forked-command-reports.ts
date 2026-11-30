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
  createClaudeFollowedFork,
  projectClaudeFollowedFork,
  readClaudeFollowedFork,
  writeClaudeForkedRows,
  type ClaudeFollowedFork,
  type ClaudeForkedCommandRoute,
  type ClaudeForkedRow
} from './claude-forked-command-follow'

export type { ClaudeForkedCommandRoute } from './claude-forked-command-follow'

/** How often a followed transcript is read again. */
export const CLAUDE_FORKED_REREAD_MS = 250
/** After success, the report is read once the file has not grown for this long... */
export const CLAUDE_FORKED_QUIET_MS = 750
/** ...or this long after the success, whichever comes first. */
export const CLAUDE_FORKED_FINAL_WINDOW_MS = 3_000
/** The longest wait between rereads of a running fork whose transcript stays unchanged. */
const IDLE_REREAD_MAX_MS = 2_000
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

function defaultTimer(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class ClaudeForkedCommandReports {
  private readonly followed = new Map<string, ClaudeFollowedFork>()
  /** Every task this acquisition followed, one id per fork run: its delayed calls must not reopen a
   *  settled row, and no later start of it is followed again. */
  private readonly followedTasks = new Set<string>()
  /** Stops being decided; nothing is read or written meanwhile. */
  private holds = 0
  /** The one optional batch an acquisition may hold back. */
  private held: ClaudeFollowedFork | null = null

  constructor(private readonly deps: ClaudeForkedCommandReportsDeps) {}

  /** Task frames from the provider, after the decoder and identities have read them. */
  observe(message: Record<string, unknown>): void {
    const id = message.type === 'system' ? claudeTaskId(message) : null
    if (!id) {
      return
    }
    const known = this.followed.get(id)
    if (message.subtype === 'task_started') {
      if (known && !isSameStart(known, message)) {
        this.revoke(known)
      } else if (!known && !this.followedTasks.has(id)) {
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
    return this.followedTasks.has(taskId)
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
    followed.revoked = true
    followed.abort.abort()
    followed.cancelTimer?.()
    followed.cursor?.close()
    followed.cursor = null
    followed.pending = null
    if (this.held === followed) {
      this.held = null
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
        this.holds--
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
    this.revoke()
    this.followedTasks.clear()
  }

  private notified(known: ClaudeFollowedFork, message: Record<string, unknown>): void {
    const selection = this.deps.taskInvocations.selection(message, known.taskId)
    const runId = claudeText(message.run_id)
    const uuid = claudeText(message.uuid)
    if (known.drain !== null && uuid !== null && uuid === known.drain.uuid) {
      return
    }
    if (
      message.status !== 'completed' ||
      !selection?.current ||
      known.drain !== null ||
      (runId !== null && known.runId !== null && runId !== known.runId)
    ) {
      this.revoke(known)
      return
    }
    const at = this.now()
    known.drain = { at, lastGrowth: at, uuid }
    this.schedule(known, 0)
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
    this.followedTasks.add(id)
    this.schedule(followed, 0)
  }

  private authorized(followed: ClaudeFollowedFork): boolean {
    const route = this.deps.route()
    return (
      !followed.revoked &&
      this.followed.get(followed.taskId) === followed &&
      route !== null &&
      route.providerSessionId === followed.route.providerSessionId &&
      route.projectsDir === followed.route.projectsDir &&
      route.cwd === followed.route.cwd &&
      this.deps.sink.optionalRoom?.(0, 0)?.epoch === followed.epoch
    )
  }

  private schedule(followed: ClaudeFollowedFork, ms: number): void {
    followed.cancelTimer?.()
    if (followed.revoked) {
      return
    }
    followed.cancelTimer = (this.deps.setTimer ?? defaultTimer)(() => {
      followed.cancelTimer = undefined
      void this.pump(followed)
    }, ms)
  }

  private async pump(followed: ClaudeFollowedFork): Promise<void> {
    if (followed.revoked || followed.reading) {
      return
    }
    const now = this.now()
    const expired = followed.drain
      ? now > followed.drain.at + CLAUDE_FORKED_FINAL_WINDOW_MS + HELD_REPORT_MAX_MS
      : now > followed.startedAt + RUNNING_MAX_MS
    if (!this.authorized(followed) || expired) {
      this.revoke(followed)
      return
    }
    const waits =
      this.holds > 0 ||
      (followed.pending !== null && !this.write(followed)) ||
      (this.held !== null && this.held !== followed)
    if (waits || followed.finished) {
      if (!waits && !followed.pending) {
        this.revoke(followed)
      } else {
        this.schedule(followed, CLAUDE_FORKED_REREAD_MS)
      }
      return
    }
    const read = await readClaudeFollowedFork(followed)
    if (followed.revoked) {
      return
    }
    if (read === null) {
      this.revoke(followed)
      return
    }
    this.stage(followed, projectClaudeFollowedFork(followed, read.lines))
    const drain = followed.drain
    if (drain) {
      const at = this.now()
      if (read.grew) {
        drain.lastGrowth = at
      }
      // Past the window, bytes already on disk are still read (within the held-report expiry).
      // A file not found or opened yet is not quiet; only the window ends that wait.
      const settled =
        (followed.cursor !== null && at - drain.lastGrowth >= CLAUDE_FORKED_QUIET_MS) ||
        at >= drain.at + CLAUDE_FORKED_FINAL_WINDOW_MS
      if (!read.more && settled) {
        followed.finished = true
        this.stage(followed, claudeFollowedForkReport(followed, true))
        followed.cursor?.close()
        followed.cursor = null
        if (!followed.pending) {
          this.revoke(followed)
          return
        }
      }
    }
    followed.idleReads = read.grew || drain ? 0 : followed.idleReads + 1
    const idle = Math.min(CLAUDE_FORKED_REREAD_MS * 2 ** followed.idleReads, IDLE_REREAD_MAX_MS)
    this.schedule(followed, read.more && !followed.pending ? 0 : idle)
  }

  private stage(followed: ClaudeFollowedFork, rows: readonly ClaudeForkedRow[]): void {
    if (rows.length > 0) {
      followed.pending = [...(followed.pending ?? []), ...rows]
      this.held = followed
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
    if (!this.deps.writable() || this.holds > 0) {
      return false
    }
    const outcome = writeClaudeForkedRows(this.deps.sink, followed, followed.pending)
    if (outcome === 'refused') {
      this.revoke(followed)
    } else if (outcome === 'written') {
      followed.pending = null
      if (this.held === followed) {
        this.held = null
      }
    }
    return outcome === 'written'
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

/** The same start delivered again; any other start of a followed task replaces what was followed. */
function isSameStart(followed: ClaudeFollowedFork, message: Record<string, unknown>): boolean {
  const uuid = claudeText(message.uuid)
  return uuid !== null && uuid === followed.startUuid && followed.drain === null
}
