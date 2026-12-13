import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatReplyHasActions } from './mobile-native-chat-reply-actions'

const said = (id: string, role: 'user' | 'assistant', text: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields the function under test reads
  ({ id, role, blocks: [{ type: 'text', text }], timestamp: 0 }) as unknown as NativeChatMessage
const idle = () => false

describe('mobileNativeChatReplyHasActions', () => {
  it('keeps actions off a reply a steer interrupted, for the turn’s last words', () => {
    const rows = [
      said('u1', 'user', 'go'),
      said('a1', 'assistant', 'checking'),
      said('u2', 'user', 'also this'),
      said('a2', 'assistant', 'done')
    ]
    const keys = ['t1', 't1', 't1', 't1']
    expect(mobileNativeChatReplyHasActions(rows, keys, 1, idle)).toBe(false)
    expect(mobileNativeChatReplyHasActions(rows, keys, 3, idle)).toBe(true)
  })

  it('gives the last reply before a new turn its actions', () => {
    const rows = [said('a1', 'assistant', 'done'), said('u2', 'user', 'next')]
    expect(mobileNativeChatReplyHasActions(rows, ['t1', 't2'], 0, idle)).toBe(true)
  })

  it('treats every message as a turn end without turn keys', () => {
    const rows = [said('a1', 'assistant', 'done'), said('u2', 'user', 'next')]
    expect(mobileNativeChatReplyHasActions(rows, [undefined, undefined], 0, idle)).toBe(true)
  })
})
