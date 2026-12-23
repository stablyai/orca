import { expect, it, vi } from 'vitest'
import { concludeMobileDictationFailure } from './mobile-dictation-failure'

// The setup messages pull in Expo, which this path only asks about the error's kind.
vi.mock('../dictation/mobile-dictation-setup', () => ({
  isDictationSetupRequiredError: () => false,
  isSpeechlessServerError: () => false
}))

it('marks the words recovered from a failed recording as partial, so a call never sends them', () => {
  const onTranscript = vi.fn()
  concludeMobileDictationFailure(
    {
      recording: { current: { clear: () => {} } },
      keptTranscript: { take: () => 'half a sent' },
      onTranscript: { current: onTranscript },
      reportError: () => {}
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the failure path reads only these.
    } as never,
    'dictation-1',
    new Error('recognition failed'),
    false
  )
  expect(onTranscript).toHaveBeenCalledExactlyOnceWith('half a sent', true)
})
