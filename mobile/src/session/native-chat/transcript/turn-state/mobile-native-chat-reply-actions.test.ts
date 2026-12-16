import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatReplyActionIndices } from './mobile-native-chat-reply-actions'

const said = (id: string, role: 'user' | 'assistant', text: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields the function under test reads
  ({ id, role, blocks: [{ type: 'text', text }], timestamp: 0 }) as unknown as NativeChatMessage
const idle = () => false

describe('mobileNativeChatReplyActionIndices', () => {
  it('keeps actions off a reply a steer interrupted, for the turn’s last words', () => {
    const rows = [
      said('u1', 'user', 'go'),
      said('a1', 'assistant', 'checking'),
      said('u2', 'user', 'also this'),
      said('a2', 'assistant', 'done')
    ]
    const keys = ['t1', 't1', 't1', 't1']
    expect([...mobileNativeChatReplyActionIndices(rows, keys, idle)]).toEqual([3])
  })

  it('gives each settled turn’s last reply its actions, including before a follow-up turn', () => {
    const rows = [
      said('a1', 'assistant', 'done'),
      said('u2', 'user', 'next'),
      said('a2', 'assistant', 'still going')
    ]
    expect([
      ...mobileNativeChatReplyActionIndices(rows, ['t1', 't2', 't2'], (i) => i >= 1)
    ]).toEqual([0])
    expect([...mobileNativeChatReplyActionIndices(rows, ['t1', 't2', 't2'], idle)]).toEqual([2, 0])
  })

  it('treats every user message as a turn end without turn keys', () => {
    const rows = [said('a1', 'assistant', 'done'), said('u2', 'user', 'next')]
    expect([...mobileNativeChatReplyActionIndices(rows, [undefined, undefined], idle)]).toEqual([0])
  })
})
