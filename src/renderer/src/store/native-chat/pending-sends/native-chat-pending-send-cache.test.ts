import { expect, it } from 'vitest'
import {
  prunePendingSends,
  type NativeChatPendingSend
} from '#shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  appendPendingSendCache,
  readPendingSendCache,
  writePendingSendCache
} from './native-chat-pending-send-cache'

const row = (id: string, role: 'user' | 'assistant', text: string): NativeChatMessage => ({
  id,
  role,
  blocks: [{ type: 'text', text }],
  timestamp: null,
  source: 'transcript'
})

it.each(['rejected', 'unconfirmed'] as const)(
  'keeps a %s message when others are sent, and lets them arrive',
  (delivery) => {
    const scope = { paneKey: delivery, agent: 'codex' }
    const ids = () => readPendingSendCache(scope).map(({ id }) => id)
    const send = (id: string, text: string, state: Partial<NativeChatPendingSend> = {}) =>
      appendPendingSendCache(scope, {
        id,
        text,
        imagePaths: [`/${id}.png`],
        sentAt: 1,
        afterMessageId: 'before',
        ...state
      })

    send('blue', 'look', { delivery })
    send('red', 'look')
    send('next', 'and this')
    expect(ids()).toEqual(['blue', 'red', 'next'])

    // Agents can merge messages that waited into one row.
    const transcript = [
      row('before', 'assistant', 'hi'),
      row('merged', 'user', 'look\nand this'),
      row('reply', 'assistant', 'ok')
    ]
    const prune = () =>
      writePendingSendCache(scope, prunePendingSends(readPendingSendCache(scope), transcript))
    prune()
    expect(ids()).toEqual(['blue'])

    for (let i = 0; i < 9; i++) {
      send(`lost ${i}`, `lost ${i}`, { unanswered: { since: 1 } })
      send(`sent ${i}`, `sent ${i}`)
    }
    expect(ids().filter((id) => !id.startsWith('sent'))).toEqual([
      'blue',
      ...Array.from({ length: 9 }, (_, i) => `lost ${i}`)
    ])
    expect(ids().filter((id) => id.startsWith('sent'))).toHaveLength(8)

    send('red again', 'look')
    transcript.push(row('landed', 'user', 'look'), row('reply 2', 'assistant', 'ok'))
    prune()
    expect(ids()).not.toContain('red again')
  }
)
