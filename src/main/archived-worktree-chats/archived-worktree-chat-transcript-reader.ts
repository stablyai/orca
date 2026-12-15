import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import type {
  ArchivedWorktreeChatFallbackPreview,
  ArchivedWorktreeChatMessage,
  ArchivedWorktreeChatToolCall,
  ArchivedWorktreeChatTranscriptReadArgs,
  ArchivedWorktreeChatTranscriptReadResult
} from '../../shared/archived-worktree-chats/archived-worktree-chat-types'
import type { NativeChatMessage } from '../../shared/native-chat/native-chat-types'
import { journalDomainDatabasePath } from '../native-chat/agent-session-journal/database/journal-host-database'
import { openNativeChatTranscript } from '../native-chat/transcript-discovery/native-chat-open-wake'
import { readNativeChatTranscriptTail } from '../native-chat/transcript-tail-reader'
import { readArchivedWorktreeJournalFromWorker } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { formatToolInputPreview } from './archived-worktree-tool-preview'

const DEFAULT_ARCHIVED_TRANSCRIPT_LIMIT = 400

function buildFallbackMessages(
  fallbackPreview: ArchivedWorktreeChatFallbackPreview | undefined
): ArchivedWorktreeChatMessage[] {
  const messages: ArchivedWorktreeChatMessage[] = []
  if (fallbackPreview?.firstUserPrompt?.trim()) {
    messages.push({
      id: 'fallback-user-1',
      role: 'user',
      text: fallbackPreview.firstUserPrompt.trim()
    })
  }
  if (fallbackPreview?.lastAssistantExcerpt?.trim()) {
    messages.push({
      id: 'fallback-assistant-1',
      role: 'assistant',
      text: fallbackPreview.lastAssistantExcerpt.trim()
    })
  }
  return messages
}

function mapNativeChatMessages(
  rawMessages: readonly NativeChatMessage[]
): ArchivedWorktreeChatMessage[] {
  const result: ArchivedWorktreeChatMessage[] = []
  let pendingThinking: string[] = []
  let pendingToolCalls: ArchivedWorktreeChatToolCall[] = []

  for (const message of rawMessages) {
    const textParts: string[] = []
    const toolCalls: ArchivedWorktreeChatToolCall[] = []

    for (const block of message.blocks) {
      if (block.type === 'text' && block.text.trim()) {
        textParts.push(block.text)
      } else if (block.type === 'tool-call') {
        const inputPreview = formatToolInputPreview(block.input)
        toolCalls.push({
          name: block.name || 'tool',
          ...(inputPreview ? { inputPreview } : {})
        })
      }
    }

    if (message.role === 'reasoning') {
      const thought = textParts.join('\n\n').trim()
      if (thought) {
        pendingThinking.push(thought)
      }
      continue
    }
    if (message.role === 'tool') {
      if (toolCalls.length > 0) {
        pendingToolCalls.push(...toolCalls)
      }
      continue
    }

    const role =
      message.role === 'user' || message.role === 'assistant' || message.role === 'system'
        ? message.role
        : 'assistant'
    const allTools = role === 'assistant' ? [...pendingToolCalls, ...toolCalls] : toolCalls
    const thinking =
      role === 'assistant' && pendingThinking.length > 0 ? pendingThinking.join('\n\n') : undefined
    if (role === 'assistant') {
      pendingToolCalls = []
      pendingThinking = []
    }

    const text = textParts.join('\n\n').trim()
    if (!text && allTools.length === 0 && !thinking) {
      continue
    }
    result.push({
      id: message.id || `transcript-${result.length}`,
      role,
      text,
      ...(thinking ? { thinking } : {}),
      ...(typeof message.timestamp === 'number'
        ? { timestamp: new Date(message.timestamp).toISOString() }
        : {}),
      ...(allTools.length > 0 ? { toolCalls: allTools } : {})
    })
  }
  return result
}

export async function readArchivedWorktreeChatTranscript(
  args: ArchivedWorktreeChatTranscriptReadArgs,
  options: { userDataDir: string }
): Promise<ArchivedWorktreeChatTranscriptReadResult> {
  const limit =
    args.limit && Number.isFinite(args.limit) && args.limit > 0
      ? Math.min(Math.floor(args.limit), 2000)
      : DEFAULT_ARCHIVED_TRANSCRIPT_LIMIT
  const parsedHost = parseExecutionHostId(args.executionHostId)
  const isLocalHost = !parsedHost || parsedHost.id === LOCAL_EXECUTION_HOST_ID

  // Remote/SSH hosts cannot be read via local filesystem directly; degrade cleanly to fallback preview.
  if (!isLocalHost) {
    return {
      source: 'fallback',
      messages: buildFallbackMessages(args.fallbackPreview),
      notice: 'remote-host-fallback'
    }
  }

  // Level 1: Orca structured journal SQLite (independent of deleted worktree directory).
  if (args.orcaJournalSessionId) {
    try {
      const journalResult = await readArchivedWorktreeJournalFromWorker({
        dbPath: journalDomainDatabasePath(options.userDataDir),
        orcaSessionId: args.orcaJournalSessionId,
        limit
      })
      if (journalResult.found && journalResult.messages.length > 0) {
        return {
          source: 'journal',
          messages: journalResult.messages,
          hasMore: journalResult.hasMore
        }
      }
    } catch (error) {
      console.warn('[archived-worktree-chats] journal read failed, falling back:', error)
    }
  }

  // Level 2: Native provider transcript file via existing transcript tail reader.
  const transcriptLookupId = args.providerSessionId ?? args.orcaJournalSessionId
  if (transcriptLookupId) {
    try {
      const { transcriptPath, waking } = openNativeChatTranscript(
        transcriptLookupId,
        args.transcriptFilePath ?? undefined,
        true
      )
      await waking
      const tail = await readNativeChatTranscriptTail({
        agent: args.agent,
        sessionId: transcriptLookupId,
        transcriptPath,
        limit,
        sourceOrder: true
      })
      if (!('error' in tail) && tail.messages.length > 0) {
        const mapped = mapNativeChatMessages(tail.messages)
        if (mapped.length > 0) {
          return {
            source: 'transcript',
            messages: mapped,
            hasMore: tail.hasMore
          }
        }
      }
    } catch (error) {
      console.warn('[archived-worktree-chats] native transcript read failed, falling back:', error)
    }
  }

  // Level 3: Fallback preview captured before worktree deletion.
  return {
    source: 'fallback',
    messages: buildFallbackMessages(args.fallbackPreview),
    notice: 'source-unavailable'
  }
}
