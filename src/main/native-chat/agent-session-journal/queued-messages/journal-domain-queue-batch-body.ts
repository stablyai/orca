import { isDeepStrictEqual } from 'node:util'
import { typedOnAnotherDevice } from '../../../bots/turns/bot-typed-in-orca'
import {
  personTypistOf,
  typistOtherThanViewer
} from '../../../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  MAX_PROMPT_BYTES,
  SendBodyStructure
} from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { offsetSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import type { QueuedMessageRow } from './queued-message-table'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueueBatchBlock
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'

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
  let imagesBefore = 0
  for (const [index, { body }] of cards.entries()) {
    const imageCount = body.blocks.filter((block) => block.type === 'image-ref').length
    const typist = typistOtherThanViewer(personTypistOf(body.typedBy), undefined)?.name.replace(
      /[\r\n]+/g,
      ' '
    )
    appendText(
      `${index ? '\n\n---\n\n' : ''}Queued ${index + 1}${typist ? ` (from ${typist})` : ''}\n\n`
    )
    let adjacentText = false
    for (const block of body.blocks) {
      if (block.type === 'text') {
        if (block.text.length > 0) {
          if (adjacentText) {
            appendText('\n')
          }
          appendText(offsetSentImagePromptMarkers(block.text, imageCount, imagesBefore))
          adjacentText = true
        }
      } else {
        flushText()
        spend(Buffer.byteLength(JSON.stringify(block)) + Number(blocks.length > 0))
        blocks.push(block)
        adjacentText = false
      }
    }
    imagesBefore += imageCount
    if (body.skills) {
      skills.push(...body.skills)
    }
  }
  flushText()
  const parsed = SendBodyStructure.safeParse({
    kind: 'message',
    role: 'user',
    blocks,
    ...(skills.length ? { skills } : {})
  })
  if (!parsed.success) {
    refuseBatch('limits')
  }
  const sender = cards[0]?.body.typedBy
  const oneSender = cards.every(({ body }) => isDeepStrictEqual(body.typedBy, sender))
  // A teammate's mark outlives the batch, whoever else's messages it joins.
  const ofTeam = cards.find(({ body: { typedBy } }) => typedBy?.by === 'device' && typedBy.share)
  const typedBy =
    (oneSender ? sender : undefined) ??
    ofTeam?.body.typedBy ??
    cards.find(typedOnAnotherDevice)?.body.typedBy ??
    cards.find(({ body }) => body.typedBy?.by === 'agent')?.body.typedBy
  const normalizedTypedBy =
    typedBy?.by === 'device'
      ? {
          by: 'device' as const,
          deviceId: typedBy.deviceId,
          own: typedBy.own,
          // Several senders' message is no one account's.
          ...(oneSender ? { accountId: typedBy.accountId } : {}),
          ...(ofTeam ? { share: true as const } : {})
        }
      : typedBy
  return { ...parsed.data, ...(normalizedTypedBy ? { typedBy: normalizedTypedBy } : {}) }
}
