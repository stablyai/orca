/** Bound a structured journal as transcript-shaped output for the terminal view of a structured worker. */

import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  projectStructuredItemToNativeChat,
  projectStructuredItemsToNativeChat,
  stripBoundedTextMarker
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isBoundedToolInput } from '../../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  boundWorkerTranscriptTail,
  PAYLOAD_WARNINGS
} from '../transcripts/worker-transcript-payload'

/** A chat worker's output copy, saved by releases before references. */
export type WorkerStructuredJournalArchive = {
  version: 1
  agent: AgentType
  processIncarnation: string
  messages: NativeChatMessage[]
  limited: boolean
  warnings: string[]
}

// V1 recorded lost sessions only in these warnings, even when it saved no messages.
function journalUnavailable(warning: string): boolean {
  return (
    warning ===
      'The structured session was already closed, so its journal could not be preserved.' ||
    warning ===
      'The latest session of this conversation was already closed, so its journal could not be preserved; earlier sessions were.' ||
    /^None of this conversation's (?:[2-9]|[1-9]\d+) sessions could be read, so its journal could not be preserved\.$/.test(
      warning
    ) ||
    /^The latest (?:[2-9]|[1-9]\d+) sessions of this conversation were already closed, so their journals could not be preserved; earlier sessions were\.$/.test(
      warning
    )
  )
}

// Check the original fields before projection joins prompts and page bounds clip off their markers.
function clippedJournalItem(item: AgentJournalRenderItem): boolean {
  return (
    (item.shortened === true || clippedBody(item.body)) &&
    projectStructuredItemToNativeChat(item) !== null
  )
}

function clippedBody(body: AgentJournalRenderItem['body']): boolean {
  switch (body.kind) {
    case 'tool-call':
      return body.output?.truncated === true || isBoundedToolInput(body.input)
    case 'diff':
      return body.patch.truncated
    case 'approval':
      return marked(body.title) || marked(body.detail ?? '')
    case 'question':
      return marked(body.question) || body.options.some((option) => marked(option.label))
    case 'message':
      return body.blocks.some((block) => {
        switch (block.type) {
          case 'text':
            // Legacy imports keep assistant prose whole, including quoted markers.
            return body.role !== 'assistant' && marked(block.text)
          case 'tool-call':
            return isBoundedToolInput(block.input)
          case 'tool-result':
            return marked(block.output)
          case 'subagent-group':
            return block.agents.some((agent) => marked(agent.label))
          default:
            return false
        }
      })
    default:
      return false
  }
}

function marked(text: string): boolean {
  return stripBoundedTextMarker(text).truncated
}

/** History can shorten messages, tool results and diff patches, or replace entire rows. */
export function journalSourceClipping(input: {
  items?: readonly AgentJournalRenderItem[]
  messages: readonly NativeChatMessage[]
  alreadyBounded?: boolean
  warnings: readonly string[]
}): string[] {
  const warnings = input.alreadyBounded ? input.warnings : []
  const clipped = input.messages.some((message) => {
    if (
      message.shortened === true ||
      message.blocks.some(
        (block) => block.type === 'tool-result' && block.fullOutputItemId !== undefined
      )
    ) {
      return true
    }
    const block = message.blocks[0]
    return (
      message.role === 'system' &&
      block?.type === 'text' &&
      block.presentation === 'history-item-too-large'
    )
  })
  const payloadClipped =
    clipped ||
    input.items?.some(clippedJournalItem) ||
    warnings.some((warning) => PAYLOAD_WARNINGS.has(warning))
  return [
    ...(warnings.some(journalUnavailable) ? ['journal_unavailable'] : []),
    ...(payloadClipped ? ['transcript_payload'] : [])
  ]
}

// A session journal can grow without limit.
const STRUCTURED_ARCHIVE_MAX_BYTES = 262_144

/** Redact and bound newest-first so final answers survive; forward wire bounding first would discard them. */
export function boundStructuredJournalTail(items: readonly AgentJournalRenderItem[]): {
  messages: NativeChatMessage[]
  limited: boolean
  warnings: string[]
} {
  return boundWorkerTranscriptTail(
    projectStructuredItemsToNativeChat(items),
    STRUCTURED_ARCHIVE_MAX_BYTES
  )
}
