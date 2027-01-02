import { readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import type { AutomationClaudeChatTurn } from '#shared/backend/backend-service-constants'
import { readClaudeTranscriptTail } from '../claude/transcripts/claude-transcript-tail'
import { isFinishedTurn } from '../claude/transcripts/claude-conversation-fork-boundary'
import { isClaudeTranscriptRootPrompt } from '../claude/transcripts/claude-transcript-root-prompt'
import {
  claudeTranscriptAssistantIdentities,
  createClaudeReusedMessageIdObserver
} from '../claude/transcripts/claude-reused-message-ids'
import {
  claudeRecord,
  claudeText,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../claude/structured/journal/claude-structured-item-translation'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'
import {
  addClaudeUsageTurn,
  parseClaudeUsageSourceRecord,
  readClaudeUsageScanFile,
  type ClaudeUsageParsedSourceTurn
} from './transcript-record-parser'
import { aggregateClaudeUsage } from './usage-aggregation'
import { attributeClaudeUsageTurns } from './worktree-attribution'
import type { ClaudeUsageSession } from './types'

/** The finished turn this prompt opened, proven by its exact reply; another reply in the interval is no evidence. */
async function readRootTurn(
  transcript: string,
  turn: AutomationClaudeChatTurn
): Promise<Record<string, unknown>[] | null> {
  const tail = await readClaudeTranscriptTail({
    filePath: transcript,
    leafUuid: turn.promptUuid,
    requireLinearSession: turn.sessionId,
    includeParallelCalls: true,
    strictSuffix: true,
    check: () => {}
  })
  if (!tail || tail.rewound || tail.partial) {
    return null
  }
  const ids = createClaudeReusedMessageIdObserver()
  tail.rows.forEach(ids.observe)
  const nextPrompt = tail.rows.findIndex(isClaudeTranscriptRootPrompt)
  const rows = nextPrompt === -1 ? tail.rows : tail.rows.slice(0, nextPrompt)
  const replied = rows.some((row) => {
    if (row.sessionId !== turn.sessionId || row.isSidechain === true) {
      return false
    }
    const envelope = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
    if (envelope?.role !== 'assistant') {
      return false
    }
    const { source, frame } = claudeTranscriptAssistantIdentities(envelope, row, ids)
    const at = Date.parse(String(row.timestamp))
    return (
      ((source?.provider === 'claude' && source.uuid === turn.replyUuid) ||
        (frame.provider === 'claude' && frame.uuid === turn.replyUuid)) &&
      at >= turn.startedAt &&
      at <= turn.completedAt
    )
  })
  // Claude can go on after its last text, and every usage row needs a time within the turn.
  return replied &&
    isFinishedTurn(rows) &&
    rows.every(
      (row) => row.type !== 'assistant' || Date.parse(String(row.timestamp)) <= turn.completedAt
    )
    ? rows
    : null
}

async function readChildren(
  dir: string,
  rows: readonly Record<string, unknown>[],
  turn: AutomationClaudeChatTurn
): Promise<ClaudeUsageParsedSourceTurn[] | null> {
  const files = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if (isFileMissing(error)) {
      return []
    }
    throw error
  })
  const children = completedChildIds(rows)
  // Claude's own `model-calls` bookkeeping is no agent, and the usage scan does not count it either.
  if (!children || files.some((file) => file.isDirectory() && file.name !== 'model-calls')) {
    return null
  }
  const usage: ClaudeUsageParsedSourceTurn[] = []
  for (const { name } of files) {
    if (!name.endsWith('.jsonl')) {
      continue
    }
    const file = await readClaudeUsageScanFile(join(dir, name))
    const childId = basename(name, '.jsonl').replace(/^agent-/, '')
    const overlaps = file.turns.some(({ timestamp }) => {
      const at = Date.parse(timestamp)
      return !Number.isFinite(at) || (at >= turn.startedAt && at <= turn.completedAt)
    })
    if (!children.delete(childId)) {
      if (overlaps) {
        return null
      }
      continue
    }
    if (
      file.committedLineCount !== file.processedFile.lineCount ||
      !file.turns.length ||
      file.turns.some(({ timestamp }) => {
        const at = Date.parse(timestamp)
        return !Number.isFinite(at) || at < turn.startedAt || at > turn.completedAt
      })
    ) {
      return null
    }
    for (const entry of file.turns) {
      usage.push({ ...entry, sessionId: turn.sessionId })
    }
  }
  return children.size > 0 ? null : usage
}

function completedChildIds(rows: readonly Record<string, unknown>[]): Set<string> | null {
  const launches = new Set<string>()
  const children = new Set<string>()
  for (const row of rows) {
    const envelope = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
    if (!envelope) {
      continue
    }
    for (const { id, name } of claudeToolUses(envelope)) {
      if (name === 'Task' || name === 'Agent') {
        launches.add(id)
      }
    }
    const result = claudeRecord(row.toolUseResult)
    const agentId = result?.status === 'completed' ? claudeText(result.agentId) : null
    const [tool] = claudeToolResults(envelope)
    if (agentId && tool && !tool.failed && launches.delete(tool.toolUseId)) {
      children.add(agentId)
    }
  }
  // Async or unproved children can log usage later, so their parent's count is incomplete.
  return launches.size === 0 ? children : null
}

export async function readClaudeReusedChatWindowUsage(
  turn: AutomationClaudeChatTurn,
  profileDirs: string[]
): Promise<ClaudeUsageSession | null> {
  const files = await listClaudeTranscriptFiles(profileDirs)
  const candidates = new Set<string>()
  for (const path of files) {
    if (basename(path) === `${turn.sessionId}.jsonl`) {
      candidates.add(await realpath(path))
    }
  }
  if (candidates.size !== 1) {
    return null
  }
  const [transcript] = candidates
  const root = await readRootTurn(transcript, turn)
  if (!root) {
    return null
  }
  const children = await readChildren(
    join(dirname(transcript), turn.sessionId, 'subagents'),
    root,
    turn
  )
  if (!children) {
    return null
  }
  const byKey = new Map<string, ClaudeUsageParsedSourceTurn>()
  const usage: ClaudeUsageParsedSourceTurn[] = []
  for (const row of root) {
    const entry = parseClaudeUsageSourceRecord(JSON.stringify(row))
    if (entry) {
      addClaudeUsageTurn(usage, byKey, entry)
    }
  }
  for (const entry of children) {
    addClaudeUsageTurn(usage, byKey, entry)
  }
  const { sessions } = aggregateClaudeUsage(
    await attributeClaudeUsageTurns(usage, () => Promise.resolve(null))
  )
  return sessions[0] ?? null
}
