import { expect, test, vi } from 'vitest'
import { voiceFrames, type FrameRequest, type PhotoStatus } from './live-voice-frame'

test('a photo taken right after a cancel uses the token the cancel returned', async () => {
  const cancelled = Promise.withResolvers<{ photo: PhotoStatus }>()
  const sent: FrameRequest[] = []
  const frames = voiceFrames(
    (request) => {
      sent.push(request)
      return request.action === 'cancelFrame' ? cancelled.promise : new Promise(() => {})
    },
    () => {}
  )
  frames.observe({ token: 'first' })
  void frames.share('/9j/one')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  frames.cancel()
  void frames.share('/9j/two')
  cancelled.resolve({ photo: { token: 'second', id: 'first', phase: 'stopped' } })
  await vi.waitFor(() => expect(sent).toHaveLength(3))
  expect(sent[2]).toMatchObject({ action: 'shareFrame', token: 'second', image: '/9j/two' })
  frames.close()
})
