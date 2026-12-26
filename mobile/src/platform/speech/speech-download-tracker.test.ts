import { expect, it } from 'vitest'
import { activeSpeechDownload, startSpeechDownload } from './speech-download-tracker'

it('runs one download at a time and frees the slot when it settles, even on failure', async () => {
  let fail: (error: Error) => void = () => {}
  const first = startSpeechDownload(
    'en-US',
    () => new Promise<boolean>((_, reject) => (fail = reject))
  )

  expect(first).not.toBeNull()
  expect(activeSpeechDownload()?.locale).toBe('en-US')
  expect(startSpeechDownload('ru-RU', async () => true)).toBeNull()

  fail(new Error('offline'))
  await first?.done

  expect(activeSpeechDownload()).toBeNull()
  expect(startSpeechDownload('ru-RU', async () => true)).not.toBeNull()
})
