import { afterEach, expect, it, vi } from 'vitest'
import {
  activeSpeechDownload,
  SCHEDULED_INSTALL_HOLD_MS,
  clearScheduledInstall,
  speechDownloadLanguageMatches,
  speechInstallScheduled,
  startSpeechDownload
} from './speech-download-tracker'

afterEach(() => {
  vi.useRealTimers()
})

it('blocks only the same language, and a hung download of one never blocks another', async () => {
  const hung = startSpeechDownload('en-US', () => new Promise<'installed'>(() => {}))

  expect(hung).not.toBeNull()
  expect(startSpeechDownload('en-GB', async () => 'installed' as const)).toBeNull()
  expect(activeSpeechDownload('en')?.locale).toBe('en-US')
  const other = startSpeechDownload('ru-RU', async () => 'installed' as const)
  await other?.done
  expect(other).not.toBeNull()
  expect(activeSpeechDownload('ru')).toBeNull()
})

it('holds a scheduled install after a not-finished result, then lets it be requested again', async () => {
  vi.useFakeTimers()
  const first = startSpeechDownload('ca-ES', async () => 'scheduled' as const)
  await first?.done

  expect(speechInstallScheduled('ca')).toBe(true)
  expect(startSpeechDownload('ca', async () => 'installed' as const)).toBeNull()

  vi.advanceTimersByTime(SCHEDULED_INSTALL_HOLD_MS + 1)
  expect(speechInstallScheduled('ca')).toBe(false)
  expect(startSpeechDownload('ca', async () => 'installed' as const)).not.toBeNull()
})

it('frees the language when the download throws', async () => {
  await startSpeechDownload('de', () => Promise.reject(new Error('offline')))?.done

  expect(activeSpeechDownload('de')).toBeNull()
})

it('does not hold a failed download, so it can be retried at once', async () => {
  await startSpeechDownload('ru', async () => 'failed' as const)?.done

  expect(speechInstallScheduled('ru')).toBe(false)
  expect(startSpeechDownload('ru', async () => 'installed' as const)).not.toBeNull()
})

it('drops the scheduled hold once the language reads ready', async () => {
  await startSpeechDownload('fr', async () => 'scheduled' as const)?.done
  clearScheduledInstall('fr-FR')

  expect(startSpeechDownload('fr', async () => 'installed' as const)).not.toBeNull()
})

it('matches resolved tags to the requested language', () => {
  expect(speechDownloadLanguageMatches('ca-ES', 'ca')).toBe(true)
  expect(speechDownloadLanguageMatches('ca-ES', 'ru-RU')).toBe(false)
})

it("reports the running download's progress to whoever asks", async () => {
  let report: (fraction: number) => void = () => {}
  let finish: () => void = () => {}
  const started = startSpeechDownload(
    'it-IT',
    (_locale, onProgress) =>
      new Promise<'installed'>((resolve) => {
        report = onProgress
        finish = () => resolve('installed')
      })
  )

  report(0.4)
  expect(activeSpeechDownload('it')?.fraction).toBe(0.4)
  finish()
  await started?.done
  expect(activeSpeechDownload('it')).toBeNull()
})
