import { expect, it } from 'vitest'
import { positionsRevisedFrom } from '../../../../../../shared/agent-session/view/revised-in-place-lists'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../shared/native-chat/native-chat-types'
import { createNativeChatMessageListProjection } from './native-chat-message-list-projection'

const reply = (id: string, text: string, ...resultCallIds: string[]): NativeChatMessage => ({
  id,
  role: 'assistant',
  blocks: [
    { type: 'text', text },
    ...resultCallIds.map((callId): NativeChatBlock => ({
      type: 'tool-result',
      callId,
      output: `${callId} output`
    }))
  ],
  timestamp: 1,
  source: 'transcript'
})

// Perf contract (#47931): a streaming reply holding a tool result whose call is elsewhere revises
// its own row; #40251 re-projected every loaded row on each frame.
it('revises only the streaming row beside detached tool results', () => {
  const project = createNativeChatMessageListProjection()
  const earlier = reply('earlier', 'Earlier reply', 'call-a')
  const before = project([earlier, reply('live', 'So', 'call-b')]).conversation

  const streamed = [earlier, reply('live', 'So far', 'call-b')]
  const revised = project(streamed).conversation

  expect(positionsRevisedFrom(revised, before)).toContain(2)
  expect(revised.map((row) => row.id)).toEqual([
    'earlier',
    'unpaired-tool-results:["earlier",0]',
    'live',
    'unpaired-tool-results:["live",0]'
  ])
  expect(revised[2]!.blocks).toEqual([{ type: 'text', text: 'So far' }])
  expect(revised).toEqual(createNativeChatMessageListProjection()(streamed).conversation)
})
