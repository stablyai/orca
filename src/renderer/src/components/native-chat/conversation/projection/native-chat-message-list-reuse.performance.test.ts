// Perf contract: a tool added to a streaming run reads no earlier call's turn, whatever the run's
// length (#87421 made two reads of every earlier call before its rows counted as settled).

import { expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { createNativeChatMessageListProjection } from './native-chat-message-list-projection'

let turnReads = 0

/** A reply, then its tool calls, all of one turn; reading a call's turn is counted. */
function run(size: number): NativeChatMessage[] {
  return Array.from({ length: size }, (_, index) => {
    const message: NativeChatMessage = {
      id: `row-${index}`,
      role: 'assistant',
      blocks:
        index === 0
          ? [{ type: 'text', text: 'Reply' }]
          : [{ type: 'tool-call', name: 'Read', input: {}, callId: `call-${index}` }],
      timestamp: 1,
      source: 'transcript',
      journalPosition: { sequence: index + 1, index: 0 },
      turnItemId: 'turn'
    }
    return index === 0
      ? message
      : Object.defineProperty(message, 'turnItemId', {
          enumerable: true,
          get: () => {
            turnReads += 1
            return 'turn'
          }
        })
  })
}

it.each([300, 3_000, 30_000])('appends a tool to a run of %i rows', (size) => {
  const rows = run(size + 1)
  const project = createNativeChatMessageListProjection()
  project(rows.slice(0, -1))
  turnReads = 0
  const { conversation } = project(rows)
  expect(conversation.map((message) => message.blocks.length)).toEqual([size + 1])
  // The added call's own turn.
  expect(turnReads).toBe(1)
})
