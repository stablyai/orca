import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentReadEntry
} from '#shared/agent-conversations/agent-conversation-contracts'
import type { AgentStatusState, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { isCodexScriptItemId } from '#shared/native-chat/tools/native-chat-codex-script-rows'
import type { NativeChatTurnEvidence } from '../../native-chat/transcript-decoding/transcript-turn-evidence'
import { readWorkerTranscript } from '../orchestration/workers/transcripts/worker-transcript-read'
import { UNREADABLE_RECORD_PRESENTATION } from '../orchestration/workers/transcripts/worker-transcript-local-tail-read'
import { transcriptEntryBlocks } from '../orchestration/workers/transcripts/worker-transcript-payload'
import { AgentConversationRefusal } from './agent-conversation-refusal'
import { MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES } from '../../native-chat/transcript-streaming/transcript-zstd-decompression'
import {
  decodeTerminalAgentReadCursor,
  encodeTerminalAgentReadCursor,
  staleAgentReadCursor
} from './agent-read-cursor'

export type TerminalAgentReadPage = {
  entries: AgentReadEntry[]
  limited: boolean
  nextCursor: string | null
  state?: AgentStatusState
}

/** The newest messages of a terminal agent's transcript, or with `cursor` the next older ones. */
export async function readTerminalAgentPage(args: {
  orcaSessionId: string
  agent: AgentType
  sessionId: string
  transcriptPath?: string
  wslDistro?: string
  limit: number
  cursor?: string
}): Promise<TerminalAgentReadPage> {
  const { orcaSessionId } = args
  const position =
    args.cursor === undefined ? null : decodeTerminalAgentReadCursor(args.cursor, orcaSessionId)
  const transcript = await readWorkerTranscript({
    agent: args.agent,
    sessionId: args.sessionId,
    transcriptPath: args.transcriptPath,
    ...(args.wslDistro ? { wslDistro: args.wslDistro } : {}),
    limit: args.limit,
    backward: position ? { endingAt: position } : {},
    // A compressed position's version names the file's identity too.
    ...(position && !('compressed' in position)
      ? { expectedSourceFingerprint: position.sourceFingerprint }
      : {})
  })
  if (!transcript.ok) {
    if (position && transcript.reason === 'source_changed') {
      throw staleAgentReadCursor(orcaSessionId)
    }
    if (transcript.reason === 'compressed_transcript_too_large') {
      throw new AgentConversationRefusal(
        CODES.noTranscript,
        `Orca can't read agent ${orcaSessionId}'s transcript: it's compressed and unpacks to more than ${MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES / (1024 * 1024)} MiB, the most Orca reads.`
      )
    }
    throw new AgentConversationRefusal(
      CODES.noTranscript,
      `Orca couldn't read agent ${orcaSessionId}'s transcript (${transcript.reason.replaceAll('_', ' ')}).`
    )
  }
  const shortened = new Set(transcript.shortened ?? [])
  const entries = transcript.messages.flatMap((message, index): AgentReadEntry[] => {
    const entry = transcriptEntry(message)
    if (entry && isUnreadableRecordPlaceholder(message)) {
      return [{ ...entry, unreadable: true }]
    }
    if (!shortened.has(index)) {
      return entry ? [entry] : []
    }
    if (entry) {
      return [{ ...entry, shortened: true }]
    }
    // Cutting dropped every block agent read shows; the message still says it was shortened.
    return message.role === 'reasoning' || message.role === 'tool'
      ? []
      : [{ kind: 'message', role: message.role, text: '(content not shown)', shortened: true }]
  })
  const state = position ? undefined : transcriptTurnState(transcript.turn, transcript.messages)
  const older = transcript.older ?? null
  return {
    entries,
    // Content no entry shows never limits a page.
    limited:
      older !== null ||
      // A compressed transcript's record over the record cap leaves no entry, only this sign.
      transcript.clipping.includes('message_limit_or_scan_window') ||
      entries.some((entry) => entry.shortened || entry.unreadable),
    nextCursor: older
      ? encodeTerminalAgentReadCursor(
          orcaSessionId,
          'compressed' in older
            ? older
            : { ...older, sourceFingerprint: transcript.sourceFingerprint }
        )
      : null,
    ...(state ? { state } : {})
  }
}

function isUnreadableRecordPlaceholder(message: NativeChatMessage): boolean {
  return message.blocks.some(
    (block) => block.type === 'text' && block.presentation === UNREADABLE_RECORD_PRESENTATION
  )
}

/** The newest turn marker in the bytes read: a prompt with no end after it is `working`; `done`
 *  needs an explicit end whose reply is the newest entry here. Anything else is unknown. */
function transcriptTurnState(
  turn: NativeChatTurnEvidence | undefined,
  messages: readonly NativeChatMessage[]
): AgentStatusState | undefined {
  if (turn?.state === 'working') {
    return 'working'
  }
  // A background command that ends after the reply does not reopen the turn.
  const newest = messages.findLastIndex(
    (message) =>
      transcriptEntry(message) !== null &&
      !(isCodexScriptItemId(message.id) && message.blocks.some(({ type }) => type === 'tool-call'))
  )
  const reply = newest === -1 ? null : transcriptEntry(messages[newest]!)
  return turn?.state === 'completed' &&
    turn.replyIndex === newest &&
    reply?.kind === 'message' &&
    reply.role === 'assistant' &&
    reply.text.trim().length > 0
    ? 'done'
    : undefined
}

/** A transcript message's one entry, its tool calls folded in, so `limit` messages are at most
 *  `limit` entries. */
function transcriptEntry(message: NativeChatMessage): AgentReadEntry | null {
  const blocks = transcriptEntryBlocks(message)
  const text = blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .filter((part) => part.length > 0)
    .join('\n')
    .trim()
  const tools = blocks.flatMap((block) =>
    block.type === 'tool-call'
      ? [{ name: block.name, ...(block.state ? { state: block.state } : {}) }]
      : []
  )
  return text.length > 0 || tools.length > 0
    ? { kind: 'message', role: message.role, text, ...(tools.length > 0 ? { tools } : {}) }
    : null
}
