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

test('after an unheard cancel one photo is held for the next status', async () => {
  const sent: FrameRequest[] = []
  const phases: string[] = []
  const frames = voiceFrames(
    (request) => {
      sent.push(request)
      return request.action === 'cancelFrame'
        ? Promise.reject(new Error('offline'))
        : new Promise(() => {})
    },
    ({ phase }) => phases.push(phase)
  )
  frames.observe({ token: 'first' })
  void frames.share('/9j/one')
  frames.cancel()
  void frames.share('/9j/two')
  void frames.share('/9j/three')
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toHaveLength(2)
  expect(phases.at(-1)).toBe('sending')
  frames.observe({ token: 'second', id: 'first', phase: 'sending' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toHaveLength(2)
  frames.observe({ token: 'second', id: 'first', phase: 'sent' })
  await vi.waitFor(() => expect(sent).toHaveLength(3))
  expect(sent[2]).toMatchObject({ token: 'second', image: '/9j/two' })
  frames.close()
})
