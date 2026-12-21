import { typedOnAnotherDevice } from '../../bots/bot-typed-in-orca'
import {
  personTypistOf,
  typistOtherThanViewer
} from '../../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  MAX_PROMPT_BYTES,
  SendBodyStructure
} from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { sentNativeChatCitations } from '../../../shared/native-chat/input/quotes/native-chat-citation'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueueBatchBlock
} from '../../../shared/agent-session/requests/agent-session-queued-message-wire'

export function refuseBatch(block: AgentSessionQueueBatchBlock): never {
  throw new AgentSessionRefusalError(
    refuseUnclassified('agent_session_operation_invalid', QUEUE_BATCH_BLOCK_COPY[block])
  )
}

export function combinedQueueBody(
  cards: readonly Pick<QueuedMessageRow, 'body'>[]
): AgentJournalMessageItem {
  const blocks: AgentJournalMessageItem['blocks'] = []
  const skills: NonNullable<AgentJournalMessageItem['skills']> = []
  let remaining = MAX_PROMPT_BYTES - 2 // Array brackets
  const spend = (bytes: number) => {
    remaining -= bytes
    if (remaining < 0) {
      refuseBatch('limits')
    }
  }
  let text: string[] = []
  const appendText = (fragment: string) => {
    if (!text.length) {
      spend('{"type":"text","text":""}'.length + Number(blocks.length > 0))
    }
    if (fragment.length > remaining) {
      refuseBatch('limits')
    }
    // Adjacent message fragments always have a newline between them.
    spend(Buffer.byteLength(JSON.stringify(fragment)) - 2)
    text.push(fragment)
  }
  const flushText = () => {
    if (text.length) {
      blocks.push({ type: 'text', text: text.join('') })
      text = []
    }
  }
  for (const [index, { body }] of cards.entries()) {
    const typist = typistOtherThanViewer(personTypistOf(body.typedBy), undefined)?.name.replace(
      /[\r\n]+/g,
      ' '
    )
    appendText(
      `${index ? '\n\n---\n\n' : ''}Queued #${index + 1}${typist ? ` (from ${typist})` : ''}\n\n`
    )
    let adjacentText = false
    for (const block of body.blocks) {
      if (block.type === 'text') {
        if (block.text.length > 0) {
          if (adjacentText) {
            appendText('\n')
          }
          appendText(block.text)
          adjacentText = true
        }
      } else {
        flushText()
        spend(Buffer.byteLength(JSON.stringify(block)) + Number(blocks.length > 0))
        blocks.push(block)
        adjacentText = false
      }
    }
    if (body.skills) {
      skills.push(...body.skills)
    }
  }
  flushText()
  // Every card's quotes still sit in the combined words, in the order the cards joined.
  const citations = sentNativeChatCitations(
    blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n'),
    cards.flatMap(({ body }) => body.citations ?? [])
  )
  const parsed = SendBodyStructure.safeParse({
    kind: 'message',
    role: 'user',
    blocks,
    ...(skills.length ? { skills } : {}),
    ...(citations.length ? { citations } : {})
  })
  if (!parsed.success) {
    refuseBatch('limits')
  }
  const typedBy =
    cards.find(typedOnAnotherDevice)?.body.typedBy ??
    cards.find(({ body }) => body.typedBy?.by === 'agent')?.body.typedBy
  const normalizedTypedBy =
    typedBy?.by === 'device'
      ? { by: 'device' as const, deviceId: typedBy.deviceId, own: typedBy.own }
      : typedBy
  return { ...parsed.data, ...(normalizedTypedBy ? { typedBy: normalizedTypedBy } : {}) }
}
