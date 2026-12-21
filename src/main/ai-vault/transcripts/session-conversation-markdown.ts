import { createInterface } from 'node:readline'
import { realpath } from 'node:fs/promises'
import {
  codexPhysicalRolloutId,
  verifiedCodexHistorySources
} from '../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { geminiSessionContext } from '../scanners/gemini/session-scanner-gemini-parsers'
import { sessionIdFromFileName } from '../parsing/session-scanner-accumulator'
import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  formatConversationMarkdown,
  type ConversationMarkdownTurn
} from '../../../shared/native-chat/transcript/conversation-markdown'
import {
  openTranscriptReadStream,
  transcriptFileStat
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { asRecord } from '../parsing/session-record-fields'
import { parseJsonObject } from '../parsing/session-json-object'
import { decodeSessionMessage } from './session-decoded-message'
import { mainChain } from '../../claude/transcripts/claude-transcript-tail'
import {
  claudeMessageWithoutSyntheticText,
  isClaudeInjectedUserMessage
} from '../../claude/structured/journal/claude-internal-message-content'
import { decodeClaudeTranscriptRecord } from '../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { readCodexMarkdownTurns } from './codex-markdown-turns'
import { isKnownHarnessInjectedUserTurnText } from '../../../shared/agent-session/journal/harness-injected-user-turns'
import { isCursorAcpSessionStorePath } from '../../../shared/ai-vault/session-display/cursor-acp-session-path'
import {
  buildOpenCodeSqliteCandidatePath,
  splitOpenCodeSqliteCandidate
} from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { isAiVaultDatabaseAgent } from '../../../shared/ai-vault/contracts/ai-vault-session-handoff'
import {
  createMarkdownTurnSink,
  markdownTurn,
  incompleteConversation
} from './conversation-markdown-sink'

async function* readRecords(path: string) {
  const input = openTranscriptReadStream(path, { encoding: 'utf8' }, 'exact')
  const lines = createInterface({ input, crlfDelay: Infinity })
  let lineIndex = 0
  try {
    for await (const line of lines) {
      if (!line) {
        continue
      }
      // Journal import numbers every nonempty line, including whitespace-only separators.
      const index = lineIndex++
      if (!line.trim()) {
        continue
      }
      const record = parseJsonObject(line)
      if (!record) {
        incompleteConversation()
      }
      yield { record, index }
    }
  } finally {
    lines.close()
    input.destroy()
  }
}

function messageTurn(message: Record<string, unknown> | null): ConversationMarkdownTurn | null {
  if (message?.role !== 'user' && message?.role !== 'assistant') {
    return null
  }
  return markdownTurn(
    decodeSessionMessage(message.role, message.content, null, { includeTools: false })
  )
}

export async function readMessageGraph(
  path: string,
  sessionId?: string,
  selectedLeaf?: string,
  requiredAncestors?: Set<string>
): Promise<ConversationMarkdownTurn[]> {
  const nodes = new Map<string, { parent: string | null; turn: ConversationMarkdownTurn | null }>()
  let leaf: string | null = null
  for await (const { record: row, index } of readRecords(path)) {
    const fallback = `#${index}`
    if (row.type === 'session') {
      if (sessionId && typeof row.id === 'string' && row.id !== sessionId) {
        incompleteConversation()
      }
      continue
    }
    if (row.type === 'title' && row.v === 1) {
      continue
    }
    // Older linear logs predate entry IDs. Current logs link even non-message entries.
    const id = typeof row.id === 'string' ? row.id : fallback
    const parent = typeof row.parentId === 'string' || row.parentId === null ? row.parentId : leaf
    if (nodes.has(id)) {
      throw new Error('Duplicate conversation entry.')
    }
    nodes.set(id, {
      parent,
      turn: row.type === 'message' ? messageTurn(asRecord(row.message)) : null
    })
    leaf = id
  }
  const turns: ConversationMarkdownTurn[] = []
  leaf = selectedLeaf ?? leaf
  while (leaf !== null) {
    const node = nodes.get(leaf)
    if (!node) {
      throw new Error('The conversation branch is incomplete.')
    }
    if (node.turn) {
      turns.push(node.turn)
    }
    nodes.delete(leaf)
    requiredAncestors?.delete(leaf)
    leaf = node.parent
  }
  if (requiredAncestors?.size) {
    incompleteConversation()
  }
  return turns.toReversed()
}

async function readClaudeMarkdownTurns(path: string): Promise<ConversationMarkdownTurn[]> {
  const records: Record<string, unknown>[] = []
  for await (const { record: row } of readRecords(path)) {
    records.push(row)
  }
  const { rows } = mainChain(records, '')
  if (typeof (rows[0]?.parentUuid ?? rows[0]?.logicalParentUuid) === 'string') {
    throw new Error('The Claude conversation branch is incomplete.')
  }
  return rows.flatMap((row) => {
    const clean = claudeMessageWithoutSyntheticText(row)
    if (!clean || isClaudeInjectedUserMessage(clean)) {
      return []
    }
    if (clean.type === 'attachment' || clean.type === 'user') {
      const message = decodeClaudeTranscriptRecord(clean, String(clean.uuid))
      if (message?.role !== 'user') {
        return []
      }
      const text = message.blocks
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n')
      return text.trim() && !isKnownHarnessInjectedUserTurnText(text)
        ? [{ role: message.role, text }]
        : []
    }
    const turn = clean.type === 'assistant' ? messageTurn(asRecord(clean.message)) : null
    return turn ? [turn] : []
  })
}

type SessionSource = { agent: AiVaultAgent; sessionId?: string; filePath: string }

async function readGeminiJsonlTurns({ filePath, sessionId }: SessionSource) {
  let id = sessionIdFromFileName(filePath)
  const turns = new Map<string | number, ConversationMarkdownTurn | null>()
  for await (const { record, index } of readRecords(filePath)) {
    if (typeof record.sessionId === 'string') {
      id = record.sessionId
      if (sessionId && id !== sessionId) {
        return incompleteConversation()
      }
    }
    const metadata = asRecord(record.$set)
    if (
      '$rewindTo' in record ||
      '$patch' in record ||
      'messages' in record ||
      (metadata && 'messages' in metadata)
    ) {
      return incompleteConversation()
    }
    if (record.type !== 'user' && record.type !== 'gemini') {
      continue
    }
    const role = record.type === 'user' ? 'user' : 'assistant'
    const turn = geminiSessionContext(record)
      ? null
      : messageTurn({ role, content: record.content })
    turns.set(typeof record.id === 'string' ? record.id : index, turn)
  }
  if (sessionId && id !== sessionId) {
    incompleteConversation()
  }
  return Array.from(turns.values()).filter((turn) => turn !== null)
}

async function readProviderTurns({
  agent,
  sessionId,
  filePath
}: SessionSource): Promise<ConversationMarkdownTurn[]> {
  if (agent === 'cursor' && isCursorAcpSessionStorePath(filePath)) {
    throw new Error('The session store only contains a preview.')
  }
  const stat = await transcriptFileStat(filePath, 'exact')
  const file = {
    path: filePath,
    mtimeMs: stat.mtimeMs,
    modifiedAt: new Date(stat.mtimeMs).toISOString()
  }
  const turns: ConversationMarkdownTurn[] = []
  const sink = createMarkdownTurnSink(turns)
  const { parseAgentSessionFile } = await import('../parsing/session-scanner-agent-parser')
  const session = await parseAgentSessionFile(
    { agent, file, codexHome: null },
    process.platform,
    sink,
    undefined,
    (skipped) => {
      if (skipped.length) {
        incompleteConversation()
      }
    }
  )
  if (!session || (sessionId && session.sessionId !== sessionId)) {
    incompleteConversation()
  }
  return turns
}

export async function readSessionConversationMarkdown(
  args: SessionSource,
  codexRoots?: readonly string[],
  indexedRolloutPath?: string
): Promise<string> {
  const { agent, sessionId, filePath } = args
  if (isAiVaultDatabaseAgent(agent) || agent === 'devin') {
    const row =
      splitOpenCodeSqliteCandidate(filePath, agent) ??
      (sessionId
        ? splitOpenCodeSqliteCandidate(buildOpenCodeSqliteCandidatePath(filePath, sessionId), agent)
        : null)
    if (row) {
      if (sessionId && row.sessionId !== sessionId) {
        incompleteConversation()
      }
      const { readSqliteConversationMarkdownForHost } =
        await import('../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn')
      return readSqliteConversationMarkdownForHost({
        ...row,
        ...(agent === 'opencode' ? {} : { agent })
      })
    }
  }
  if (agent === 'claude') {
    return formatConversationMarkdown(await readClaudeMarkdownTurns(filePath))
  }
  if (agent === 'codex') {
    const sources = codexRoots && (await verifiedCodexHistorySources(filePath, codexRoots))
    let path = sources?.path ?? filePath
    if (indexedRolloutPath) {
      const id = codexPhysicalRolloutId(indexedRolloutPath)
      if (!id || !sources) {
        return incompleteConversation()
      }
      path = await sources.resolve(id)
      const expected = path.endsWith('.zst') ? `${indexedRolloutPath}.zst` : indexedRolloutPath
      if ((await realpath(expected)) !== path) {
        return incompleteConversation()
      }
    }
    const turns = await readCodexMarkdownTurns(path, codexRoots, sources && { ...sources, path })
    await sources?.verify()
    return formatConversationMarkdown(turns)
  }
  if (agent === 'gemini' && filePath.endsWith('.jsonl')) {
    return formatConversationMarkdown(await readGeminiJsonlTurns(args))
  }
  if (['pi', 'omp', 'openclaw', 'prime-agent'].includes(agent)) {
    return formatConversationMarkdown(await readMessageGraph(filePath, sessionId))
  }
  return formatConversationMarkdown(await readProviderTurns(args))
}
