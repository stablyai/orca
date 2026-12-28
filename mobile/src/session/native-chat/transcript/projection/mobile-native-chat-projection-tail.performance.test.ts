// Perf contract: a tool added to a streaming run, or its last call completing, reads no earlier
// call's turn, whatever the run's length (#87421 made two reads of every earlier call before its
// rows counted as settled).

import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { projectMobileNativeChatMessages } from './mobile-native-chat-projection'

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

it.each([300, 3_000, 30_000])('appends to and completes a run of %i rows', (size) => {
  const rows = run(size + 1)
  const before = projectMobileNativeChatMessages(rows.slice(0, -1), 'claude')
  turnReads = 0
  const appended = projectMobileNativeChatMessages(rows, 'claude', before)
  expect(appended.rows.map((message) => message.blocks.length)).toEqual([size + 1])
  // The added call's own turn.
  expect(turnReads).toBe(1)

  const last = rows.at(-1)!
  const completed: NativeChatMessage = {
    ...last,
    blocks: [...last.blocks, { type: 'tool-result', callId: `call-${size}`, output: 'ok' }]
  }
  turnReads = 0
  const replaced = projectMobileNativeChatMessages(
    [...rows.slice(0, -1), completed],
    'claude',
    appended
  )
  expect(replaced.rows.map((message) => message.blocks.length)).toEqual([size + 2])
  expect(turnReads).toBe(0)
})
