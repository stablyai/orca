import { expect, it } from 'vitest'
import type { NativeChatBlock, NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { buildNativeChatTranscriptSlots } from './native-chat-transcript-slots'

function message(
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatBlock[]
): NativeChatMessage {
  return { id, role, timestamp: 1, source: 'transcript', blocks }
}

const reply = message('reply', 'assistant', [{ type: 'text', text: 'Here is what I found.' }])
const ask = message('ask', 'assistant', [
  {
    type: 'tool-call',
    callId: 'ask',
    name: 'AskUserQuestion',
    input: { questions: [{ question: 'Which one?', options: [{ label: 'A' }] }] },
    state: 'running'
  }
])

function replySlot(rows: NativeChatMessage[], awaitingReader: boolean) {
  const messages = [message('prompt', 'user', [{ type: 'text', text: 'Look into it' }]), ...rows]
  const slot = buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map(() => 'prompt'),
    liveTurnKey: 'prompt',
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: true,
    lifecycleWorking: false,
    awaitingReader
  }).find((entry) => entry.kind === 'message' && entry.message.id === 'reply')
  return slot?.kind === 'message' ? slot : undefined
}

it('offers a reply its actions while the turn waits on the reader', () => {
  const paused = replySlot([reply, ask], true)
  const running = replySlot([reply, ask], false)
  expect(paused).toMatchObject({ endsResponse: true, awaitsReader: true })
  expect(running?.awaitsReader).toBeUndefined()
  expect(paused!.estimatedHeight).toBeGreaterThan(running!.estimatedHeight)
})

it('holds the actions back while the words can still grow', () => {
  expect(replySlot([reply], true)?.awaitsReader).toBeUndefined()
})
