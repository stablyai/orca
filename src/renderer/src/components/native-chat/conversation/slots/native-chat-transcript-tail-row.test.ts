import { expect, it } from 'vitest'
import { transcriptTailRow } from './native-chat-transcript-tail-row'

it('hides the opening activity during delivery and keeps activity for an unanchored running turn', () => {
  const opening = {
    liveTurnKey: undefined,
    runningTurnId: null,
    deliveryNotices: new Map([['opening', { sending: true as const }]]),
    stopping: false
  }

  expect(transcriptTailRow(true, null, opening)).toBeNull()
  expect(transcriptTailRow(true, null, { ...opening, runningTurnId: 'running' })).toBe('activity')
  expect(transcriptTailRow(true, null, { ...opening, deliveryNotices: undefined })).toBe('activity')
})
