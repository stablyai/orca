import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { speakOnDevice } from './native-read-aloud-device'

type Options = {
  useApplicationAudioSession?: boolean
  onStart?: () => void
  onDone?: () => void
}

const voice = vi.hoisted(() => {
  const spoken: Options[] = []
  return { speaking: true, spoken }
})

vi.mock('expo-speech', () => ({
  maxSpeechInputLength: 4000,
  speak: (_text: string, options: Options) => voice.spoken.push(options),
  stop: () => Promise.resolve(),
  isSpeakingAsync: () => Promise.resolve(voice.speaking),
  getAvailableVoicesAsync: () => Promise.resolve([])
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

beforeEach(() => {
  vi.useFakeTimers()
  voice.speaking = true
  voice.spoken = []
})
afterEach(() => vi.useRealTimers())

async function speak() {
  const outcome: { how: string } = { how: 'speaking' }
  void speakOnDevice('A reply.').then(
    () => (outcome.how = 'ended'),
    () => (outcome.how = 'failed')
  )
  await vi.advanceTimersByTimeAsync(0)
  return { outcome, options: voice.spoken[0] }
}

// The mic leaves the app's audio session record-only, which iOS plays nothing through.
it('speaks outside the app audio session', async () => {
  const { options } = await speak()
  expect(options.useApplicationAudioSession).toBe(false)
})

it('fails when the voice never starts', async () => {
  const { outcome } = await speak()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(outcome.how).toBe('failed')
})

it('lets a long reply finish, and settles one that goes quiet without saying so', async () => {
  const { outcome, options } = await speak()
  options.onStart?.()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(outcome.how).toBe('speaking')
  voice.speaking = false
  await vi.advanceTimersByTimeAsync(3_000)
  expect(outcome.how).toBe('ended')
})
