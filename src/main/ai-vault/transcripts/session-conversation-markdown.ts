import { createInterface } from 'node:readline'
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
  try {
    for await (const line of lines) {
      if (!line.trim()) {
        continue
      }
      const record = parseJsonObject(line)
      if (!record) {
        incompleteConversation()
      }
      yield record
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
  let fileIndex = 0
  for await (const row of readRecords(path)) {
    const fallback = `#${fileIndex++}`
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
  for await (const row of readRecords(path)) {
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
  codexRoots?: readonly string[]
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
    return formatConversationMarkdown(await readCodexMarkdownTurns(filePath, codexRoots))
  }
  if (['pi', 'omp', 'openclaw', 'prime-agent'].includes(agent)) {
    return formatConversationMarkdown(await readMessageGraph(filePath, sessionId))
  }
  return formatConversationMarkdown(await readProviderTurns(args))
}
