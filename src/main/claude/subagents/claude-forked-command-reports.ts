// Claude streams a foreground forked command's own messages only after it ends, and never its
// final reply. While it runs, its tool steps come from its own transcript on this host; after its
// success is reported, that transcript's final message becomes its report. Everything here is
// optional: a miss leaves the provider's own frames in charge.

import type { AgentJournalProducerLinkage } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION } from '../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import type { ClaudeTaskInvocations } from '../background-tasks/claude-task-invocations'
import {
  record,
  taskId as claudeTaskId,
  terminalClaudeTaskRunState
} from '../background-tasks/claude-background-task-frames'
import {
  claudeMessageIdentity,
  claudeText,
  claudeToolBody,
  claudeToolIdentity,
  type ClaudeToolUse
} from '../structured/journal/claude-structured-item-translation'
import { isClaudeForkedCommandTask } from './claude-subagent-task-frames'
import {
  ClaudeForkedTranscriptCursor,
  locateClaudeForkedCommandTranscript,
  type ClaudeForkedTranscriptRead
} from './claude-forked-command-transcript-file'
import {
  ClaudeForkedReportCandidate,
  readClaudeForkedTranscriptRecord
} from './claude-forked-command-transcript-records'

/** How often a followed transcript is read again. */
export const CLAUDE_FORKED_REREAD_MS = 250
/** After success, the report is read once the file has not grown for this long... */
export const CLAUDE_FORKED_QUIET_MS = 750
/** ...or this long after the success, whichever comes first. */
export const CLAUDE_FORKED_FINAL_WINDOW_MS = 3_000
/** A fork still running after this long is no longer followed. */
const RUNNING_MAX_MS = 60 * 60 * 1000
/** A report held back by journal pressure is dropped this long after its final window. */
const HELD_REPORT_MAX_MS = 30_000
const READ_BUDGET_BYTES = 128 * 1024
const READ_MAX_LINES = 32
const MAX_FOLLOWED = 4
/** Rereads that may still find the parent transcript before following gives up. */
const MAX_LOCATE_MISSES = 40
const MAX_CALLS = 512

export type ClaudeForkedCommandRoute = {
  /** The launch's own account projects folder. */
  projectsDir: string
  cwd: string
  providerSessionId: string
}

export type ClaudeForkedCommandReportsDeps = {
  sink: StructuredAgentSessionEventSink
  /** The fresh launch this acquisition still owns; null once it is not the current owner. */
  route: () => ClaudeForkedCommandRoute | null
  /** The provider's own deliveries are not queued ahead of an optional write. */
  writable: () => boolean
  turnScope: () => AgentJournalTurnScope
  /** This run's attempt of a task its start just announced. */
  attemptOf: (taskId: string) => number
  parentOf: (taskId: string) => string | undefined
  taskInvocations: ClaudeTaskInvocations
  now?: () => number
  setTimer?: (run: () => void, ms: number) => () => void
}

type Row = {
  identity: AgentJournalItemIdentity
  body: AgentJournalItemBody
  change: 'open' | 'close' | 'update'
}

type Followed = {
  taskId: string
  startUuid: string | null
  runId: string | null
  route: ClaudeForkedCommandRoute
  epoch: string
  turnScope: AgentJournalTurnScope
  linkage: AgentJournalProducerLinkage
  startedAt: number
  abort: AbortController
  revoked: boolean
  reading: boolean
  path: string | null
  locateMisses: number
  cursor: ClaudeForkedTranscriptCursor | null
  calls: Map<string, ClaudeToolUse>
  candidate: ClaudeForkedReportCandidate
  pending: Row[] | null
  /** Set by the matching successful notification. */
  drain: { at: number; lastGrowth: number; uuid: string | null } | null
  finished: boolean
  cancelTimer?: () => void
}

function defaultTimer(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class ClaudeForkedCommandReports {
  private readonly followed = new Map<string, Followed>()
  /** Every task this acquisition followed, one id per fork run: its delayed calls must not reopen a
   *  settled row, and no later start of it is followed again. */
  private readonly followedTasks = new Set<string>()
  /** Stops being decided; nothing is read or written meanwhile. */
  private holds = 0
  /** The one optional batch an acquisition may hold back. */
  private held: Followed | null = null

  constructor(private readonly deps: ClaudeForkedCommandReportsDeps) {}

  /** Task frames from the provider, after the decoder and identities have read them. */
  observe(message: Record<string, unknown>): void {
    if (message.type !== 'system') {
      return
    }
    const id = claudeTaskId(message)
    const known = id ? this.followed.get(id) : undefined
    if (!id) {
      return
    }
    if (message.subtype === 'task_started') {
      if (known) {
        if (!isSameStart(known, message)) {
          this.revoke(known)
        }
        return
      }
      if (!this.followedTasks.has(id)) {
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
      return
    }
    if (message.subtype !== 'task_notification') {
      return
    }
    const selection = this.deps.taskInvocations.selection(message, id)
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

  /** A delayed call of a followed task writes guarded, so it never reopens a settled row. */
  guardsCall(taskId: string): boolean {
    return this.followedTasks.has(taskId)
  }

  /** A Stop ends every followed read before its interrupt is sent, and one task's stop ends its own. */
  revoke(target?: Followed | string): void {
    if (target === undefined) {
      for (const followed of [...this.followed.values()]) {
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

  private admit(id: string, message: Record<string, unknown>): void {
    const selection = this.deps.taskInvocations.selection(message, id)
    const route = this.deps.route()
    const epoch = this.deps.sink.journalEpoch?.() ?? null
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
    const followed: Followed = {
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
      startedAt: this.now(),
      abort: new AbortController(),
      revoked: false,
      reading: false,
      path: null,
      locateMisses: 0,
      cursor: null,
      calls: new Map(),
      candidate: new ClaudeForkedReportCandidate(),
      pending: null,
      drain: null,
      finished: false
    }
    this.followed.set(id, followed)
    this.followedTasks.add(id)
    this.schedule(followed, 0)
  }

  private authorized(followed: Followed): boolean {
    const route = this.deps.route()
    return (
      !followed.revoked &&
      this.followed.get(followed.taskId) === followed &&
      route !== null &&
      route.providerSessionId === followed.route.providerSessionId &&
      route.projectsDir === followed.route.projectsDir &&
      route.cwd === followed.route.cwd &&
      this.deps.sink.journalEpoch?.() === followed.epoch
    )
  }

  private schedule(followed: Followed, ms: number): void {
    followed.cancelTimer?.()
    if (followed.revoked) {
      return
    }
    followed.cancelTimer = (this.deps.setTimer ?? defaultTimer)(() => {
      followed.cancelTimer = undefined
      void this.pump(followed)
    }, ms)
  }

  private async pump(followed: Followed): Promise<void> {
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
    if (this.holds > 0) {
      this.schedule(followed, CLAUDE_FORKED_REREAD_MS)
      return
    }
    if (followed.pending && !this.write(followed)) {
      this.schedule(followed, CLAUDE_FORKED_REREAD_MS)
      return
    }
    if (followed.finished) {
      this.revoke(followed)
      return
    }
    if (this.held && this.held !== followed) {
      this.schedule(followed, CLAUDE_FORKED_REREAD_MS)
      return
    }
    const read = await this.read(followed)
    if (followed.revoked) {
      return
    }
    if (read === null) {
      this.revoke(followed)
      return
    }
    const rows = this.project(followed, read.lines)
    if (rows.length > 0) {
      followed.pending = rows
      this.held = followed
      this.write(followed)
    }
    const drain = followed.drain
    if (drain) {
      const at = this.now()
      if (read.grew) {
        drain.lastGrowth = at
      }
      const quiet = !read.more && at - drain.lastGrowth >= CLAUDE_FORKED_QUIET_MS
      if (quiet || at >= drain.at + CLAUDE_FORKED_FINAL_WINDOW_MS) {
        this.finish(followed, !read.more)
        if (!followed.pending) {
          this.revoke(followed)
          return
        }
      }
    }
    this.schedule(followed, read.more && !followed.pending ? 0 : CLAUDE_FORKED_REREAD_MS)
  }

  private async read(followed: Followed): Promise<ClaudeForkedTranscriptRead | null> {
    followed.reading = true
    try {
      if (!followed.path) {
        // The parent transcript may not be flushed yet at the start; look again next time.
        followed.path = await locateClaudeForkedCommandTranscript(
          {
            projectsDir: followed.route.projectsDir,
            cwd: followed.route.cwd,
            sessionId: followed.route.providerSessionId,
            taskId: followed.taskId
          },
          // A long cwd's projects listing is streamed on the first and middle tries only.
          {
            scan: followed.locateMisses === 0 || followed.locateMisses === MAX_LOCATE_MISSES / 2,
            signal: followed.abort.signal
          }
        )
      }
      if (!followed.path) {
        return ++followed.locateMisses >= MAX_LOCATE_MISSES
          ? null
          : { lines: [], more: false, grew: false }
      }
      if (!followed.cursor && !followed.revoked) {
        followed.cursor = await ClaudeForkedTranscriptCursor.open(followed.path)
        if (followed.revoked) {
          followed.cursor?.close()
          followed.cursor = null
        }
      }
      return followed.cursor && !followed.revoked
        ? await followed.cursor.read(READ_BUDGET_BYTES, READ_MAX_LINES)
        : { lines: [], more: false, grew: false }
    } catch {
      return null
    } finally {
      followed.reading = false
    }
  }

  private project(followed: Followed, lines: readonly string[]): Row[] {
    const scope = { sessionId: followed.route.providerSessionId, taskId: followed.taskId }
    const rows: Row[] = []
    for (const line of lines) {
      const parsed = readClaudeForkedTranscriptRecord(line, scope)
      if (!parsed) {
        continue
      }
      followed.candidate.observe(parsed)
      if (parsed.kind === 'assistant') {
        for (const call of parsed.calls) {
          if (followed.calls.has(call.id) || followed.calls.size >= MAX_CALLS) {
            continue
          }
          followed.calls.set(call.id, call)
          rows.push({
            identity: claudeToolIdentity(scope.sessionId, call.id),
            body: claudeToolBody({ tool: call }),
            change: 'open'
          })
        }
        continue
      }
      for (const result of parsed.results) {
        // Only a call this child's own transcript made proves the result is its own; a settled
        // row (the provider's own result) is kept at the writer.
        const tool = followed.calls.get(result.toolUseId)
        if (tool) {
          followed.calls.delete(result.toolUseId)
          rows.push({
            identity: claudeToolIdentity(scope.sessionId, result.toolUseId),
            body: claudeToolBody({ tool, result }),
            change: 'close'
          })
        }
      }
    }
    return rows
  }

  /** Read once, after the matching success; an open or unread tail leaves the report missing. */
  private finish(followed: Followed, complete: boolean): void {
    followed.finished = true
    const report =
      complete && followed.cursor?.pendingTail !== true
        ? followed.candidate.report(NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION)
        : null
    followed.cursor?.close()
    followed.cursor = null
    if (!report) {
      return
    }
    const sessionId = followed.route.providerSessionId
    followed.pending = [
      ...(followed.pending ?? []),
      ...report.map(
        (row): Row => ({
          identity: claudeMessageIdentity({ sessionId, uuid: row.uuid }),
          body: { kind: 'message', role: 'assistant', blocks: row.blocks },
          change: 'update'
        })
      )
    ]
    this.held = followed
    this.write(followed)
  }

  /** Admit the held batch within the journal's existing headroom, or keep it for a retry. */
  private write(followed: Followed): boolean {
    const rows = followed.pending
    const sink = this.deps.sink
    if (!rows) {
      return true
    }
    if (!this.authorized(followed) || !sink.tryReviseResolvedItem) {
      this.revoke(followed)
      return false
    }
    if (!this.deps.writable() || this.holds > 0) {
      return false
    }
    const sized = rows.map((row) => ({
      row,
      bytes: estimateStructuredAgentSessionItemBytes(row.identity, row.body)
    }))
    const bytes = sized.reduce((total, entry) => total + entry.bytes, 0)
    if (sink.hasHeadroom && !sink.hasHeadroom(bytes, sized.length + 1)) {
      return false
    }
    const options = { ...followed.linkage, turnScope: followed.turnScope, epoch: followed.epoch }
    for (const { row, bytes: reserved } of sized) {
      const admission = sink.tryReviseResolvedItem(
        reserved,
        { kind: 'guarded-item', identity: row.identity, body: row.body, change: row.change },
        options
      )
      if (!admission.accepted) {
        this.revoke(followed)
        return false
      }
    }
    if (sink.tryPublish) {
      sink.tryPublish()
    } else {
      sink.publish()
    }
    followed.pending = null
    if (this.held === followed) {
      this.held = null
    }
    return true
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

/** The same start delivered again; any other start of a followed task replaces what was followed. */
function isSameStart(followed: Followed, message: Record<string, unknown>): boolean {
  const uuid = claudeText(message.uuid)
  return uuid !== null && uuid === followed.startUuid && followed.drain === null
}
