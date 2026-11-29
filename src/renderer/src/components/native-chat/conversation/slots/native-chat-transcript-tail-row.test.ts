import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { stripNoiseMessages } from '../../../../../../shared/native-chat/transcript/messages/native-chat-noise'
import { transcriptTailRow } from './native-chat-transcript-tail-row'

it('hides opening activity only for a shown pending send before a turn runs', () => {
  const message: NativeChatMessage = {
    id: 'opening',
    role: 'user',
    source: 'transcript',
    timestamp: null,
    blocks: [{ type: 'text', text: 'Explain this tag.' }]
  }
  const opening = {
    liveTurnKey: undefined,
    runningTurnId: null,
    shownRows: [message],
    deliveryNotices: new Map([[message.id, { sending: true as const }]]),
    stopping: false
  }

  expect(transcriptTailRow(true, null, opening)).toBeNull()
  expect(transcriptTailRow(true, null, { ...opening, runningTurnId: 'running' })).toBe('activity')
  expect(transcriptTailRow(true, null, { ...opening, deliveryNotices: undefined })).toBe('activity')

  const shownRows = stripNoiseMessages([
    { ...message, blocks: [{ type: 'text', text: '<system-reminder> Explain this tag.' }] }
  ])
  expect(transcriptTailRow(true, null, { ...opening, shownRows })).toBe('activity')
})
