// One followed forked command: reading its transcript, the rows it yields, and their guarded writes.

import type {
  AgentJournalItemBody,
  AgentJournalProducerLinkage
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION } from '../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import {
  claudeMessageIdentity,
  claudeToolBody,
  claudeToolIdentity,
  type ClaudeToolUse
} from '../structured/journal/claude-structured-item-translation'
import {
  ClaudeForkedTranscriptCursor,
  locateClaudeForkedCommandTranscript,
  type ClaudeForkedTranscriptRead
} from './claude-forked-command-transcript-file'
import {
  ClaudeForkedReportCandidate,
  readClaudeForkedTranscriptRecord
} from './claude-forked-command-transcript-records'

const READ_BUDGET_BYTES = 128 * 1024
const READ_MAX_LINES = 32
/** Rereads that may still find the parent transcript before following gives up. */
export const CLAUDE_FORKED_MAX_LOCATE_MISSES = 40
const MAX_OPEN_CALLS = 512

export type ClaudeForkedCommandRoute = {
  /** The launch's own account projects folder. */
  projectsDir: string
  cwd: string
  providerSessionId: string
}

export type ClaudeForkedRow = {
  identity: AgentJournalItemIdentity
  body: AgentJournalItemBody
  change: 'open' | 'close' | 'update'
  /** Its reserved size, measured once so a held batch is not measured again on each retry. */
  bytes: number
}

function forkedRow(
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  change: ClaudeForkedRow['change']
): ClaudeForkedRow {
  return { identity, body, change, bytes: estimateStructuredAgentSessionItemBytes(identity, body) }
}

export type ClaudeFollowedFork = {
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
  /** Rereads in a row that found nothing new while it runs; each one waits longer. */
  idleReads: number
  cursor: ClaudeForkedTranscriptCursor | null
  /** Calls its transcript made whose results have not been read yet. */
  calls: Map<string, ClaudeToolUse>
  candidate: ClaudeForkedReportCandidate
  pending: ClaudeForkedRow[] | null
  /** Set by the matching successful notification. */
  drain: { at: number; lastGrowth: number; uuid: string | null } | null
  finished: boolean
  cancelTimer?: () => void
}

export function createClaudeFollowedFork(
  fields: Pick<
    ClaudeFollowedFork,
    'taskId' | 'startUuid' | 'runId' | 'route' | 'epoch' | 'turnScope' | 'linkage' | 'startedAt'
  >
): ClaudeFollowedFork {
  return {
    ...fields,
    abort: new AbortController(),
    revoked: false,
    reading: false,
    path: null,
    locateMisses: 0,
    idleReads: 0,
    cursor: null,
    calls: new Map(),
    candidate: new ClaudeForkedReportCandidate(),
    pending: null,
    drain: null,
    finished: false
  }
}

const NOTHING_NEW: ClaudeForkedTranscriptRead = { lines: [], more: false, grew: false }

/** One bounded read; null once the file can't be followed. */
export async function readClaudeFollowedFork(
  followed: ClaudeFollowedFork
): Promise<ClaudeForkedTranscriptRead | null> {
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
          scan:
            followed.locateMisses === 0 ||
            followed.locateMisses === CLAUDE_FORKED_MAX_LOCATE_MISSES / 2,
          signal: followed.abort.signal
        }
      )
    }
    if (!followed.path) {
      return ++followed.locateMisses >= CLAUDE_FORKED_MAX_LOCATE_MISSES ? null : NOTHING_NEW
    }
    if (!followed.cursor && !followed.revoked) {
      followed.cursor = await ClaudeForkedTranscriptCursor.open(followed.path)
      if (followed.revoked) {
        followed.cursor?.close()
        followed.cursor = null
      }
    }
    return followed.cursor && !followed.revoked
      ? await followed.cursor.read(READ_BUDGET_BYTES, READ_MAX_LINES, followed.drain !== null)
      : NOTHING_NEW
  } catch {
    return null
  } finally {
    followed.reading = false
  }
}

/** Tool rows its lines prove: a call its transcript made, and that call's result. */
export function projectClaudeFollowedFork(
  followed: ClaudeFollowedFork,
  lines: readonly string[]
): ClaudeForkedRow[] {
  const scope = { sessionId: followed.route.providerSessionId, taskId: followed.taskId }
  const rows: ClaudeForkedRow[] = []
  for (const line of lines) {
    const parsed = readClaudeForkedTranscriptRecord(line, scope)
    if (!parsed) {
      continue
    }
    followed.candidate.observe(parsed)
    if (parsed.kind === 'assistant') {
      for (const call of parsed.calls) {
        if (!followed.calls.has(call.id) && followed.calls.size < MAX_OPEN_CALLS) {
          followed.calls.set(call.id, call)
          rows.push(
            forkedRow(
              claudeToolIdentity(scope.sessionId, call.id),
              claudeToolBody({ tool: call }),
              'open'
            )
          )
        }
      }
      continue
    }
    for (const result of parsed.results) {
      // A settled row (the provider's own result) is kept at the writer.
      const tool = followed.calls.get(result.toolUseId)
      if (tool) {
        followed.calls.delete(result.toolUseId)
        rows.push(
          forkedRow(
            claudeToolIdentity(scope.sessionId, result.toolUseId),
            claudeToolBody({ tool, result }),
            'close'
          )
        )
      }
    }
  }
  return rows
}

/** Its report rows, read once after the matching success; an open or unread tail has none. */
export function claudeFollowedForkReport(
  followed: ClaudeFollowedFork,
  complete: boolean
): ClaudeForkedRow[] {
  const report =
    complete && followed.cursor?.pendingTail !== true
      ? followed.candidate.report(NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION)
      : null
  const sessionId = followed.route.providerSessionId
  return (report ?? []).map((row) =>
    forkedRow(
      claudeMessageIdentity({ sessionId, uuid: row.uuid }),
      { kind: 'message', role: 'assistant', blocks: row.blocks },
      'update'
    )
  )
}

/** Admits every row within the journal's existing headroom: `held` leaves them for a retry,
 *  `refused` means the journal no longer takes them. */
export function writeClaudeForkedRows(
  sink: StructuredAgentSessionEventSink,
  followed: ClaudeFollowedFork,
  rows: readonly ClaudeForkedRow[]
): 'written' | 'held' | 'refused' {
  const revise = sink.tryReviseResolvedItem
  if (!revise) {
    return 'refused'
  }
  const bytes = rows.reduce((total, row) => total + row.bytes, 0)
  const room = sink.optionalRoom?.(bytes, rows.length + 1)
  if (room && !room.fits) {
    return 'held'
  }
  const options = { ...followed.linkage, turnScope: followed.turnScope }
  for (const { identity, body, change, bytes: reserved } of rows) {
    const resolution = { kind: 'guarded-item' as const, identity, body, change }
    if (!revise(reserved, { ...resolution, epoch: followed.epoch }, options).accepted) {
      return 'refused'
    }
  }
  if (sink.tryPublish) {
    sink.tryPublish()
  } else {
    sink.publish()
  }
  return 'written'
}
