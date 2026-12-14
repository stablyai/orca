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
import { SendBody } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueueBatchBlock
} from '../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'

export function refuseBatch(block: AgentSessionQueueBatchBlock): never {
  throw new AgentSessionRefusalError(
    refuseUnclassified('agent_session_operation_invalid', QUEUE_BATCH_BLOCK_COPY[block])
  )
}

/** One message from queued cards, as their combined send. */
export function combinedQueueBody(cards: readonly QueuedMessageRow[]): AgentJournalMessageItem {
  const blocks: AgentJournalMessageItem['blocks'] = []
  const skills: NonNullable<AgentJournalMessageItem['skills']> = []
  const files = new Set<string>()
  let text: string[] = []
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
    text.push(
      `${index ? '\n\n---\n\n' : ''}Queued #${index + 1}${typist ? ` (from ${typist})` : ''}\n\n`
    )
    let adjacentText = false
    for (const block of body.blocks) {
      if (block.type === 'text') {
        if (block.text.length > 0) {
          if (adjacentText) {
            text.push('\n')
          }
          text.push(block.text)
          adjacentText = true
        }
      } else {
        flushText()
        blocks.push(block)
        adjacentText = false
      }
    }
    if (body.skills) {
      skills.push(...body.skills)
    }
    body.files?.forEach((file) => files.add(file))
  }
  flushText()
  const parsed = SendBody.safeParse({
    kind: 'message',
    role: 'user',
    blocks,
    ...(skills.length ? { skills } : {}),
    ...(files.size ? { files: [...files] } : {})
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
