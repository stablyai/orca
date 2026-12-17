import { expect, it } from 'vitest'
import { MAX_AUDIO_DATA_URL_BYTES } from '../../../../shared/native-chat/media/native-chat-audio'
import {
  queuedSendBytesRefusal,
  QUEUED_MESSAGES_PUBLISHED_MAX_BYTES
} from './queued-message-published-bytes'

it('returns an admitted recording even when new audio would exceed the queue budget', () => {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'audio' as const, dataUrl: 'data:audio/wav;base64,AAAA' }]
  }
  const rows = [
    {
      body: JSON.stringify({
        ...body,
        blocks: [{ type: 'audio', dataUrl: 'a'.repeat(MAX_AUDIO_DATA_URL_BYTES) }]
      })
    }
  ]
  expect(queuedSendBytesRefusal(rows, body, true)).not.toBeNull()
  expect(queuedSendBytesRefusal(rows, body, true, 'return')).toBeNull()
  const text = 'x'.repeat(QUEUED_MESSAGES_PUBLISHED_MAX_BYTES)
  const full = [{ body: JSON.stringify({ ...body, blocks: [{ type: 'text', text }] }) }]
  expect(queuedSendBytesRefusal(full, body, true, 'return')).not.toBeNull()
})
