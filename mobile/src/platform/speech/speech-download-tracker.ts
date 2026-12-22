import type { SpeechDownloadOutcome } from '@orca/expo-two-way-audio'

// Phone speech downloads by language, held where the phone's recognizer is (not in a page), so a reopened page still finds them.
// Languages never block each other.
type SpeechDownload = {
  readonly locale: string
  readonly fraction: number
  readonly done: Promise<SpeechDownloadOutcome>
}

// A scheduled install (Android) reports no completion, so that language stays held until it reads ready or this long passes.
// A failed download is never held: it can be retried at once.
export const SCHEDULED_INSTALL_HOLD_MS = 120_000

const running = new Map<string, SpeechDownload>()
const scheduledUntil = new Map<string, number>()

// Progress events carry the resolved locale ("ca-ES") of the one requested ("ca"), so languages are the common key.
function languageOf(locale: string): string {
  return locale.split(/[-_]/)[0].toLowerCase()
}

export function speechDownloadLanguageMatches(a: string, b: string): boolean {
  return languageOf(a) === languageOf(b)
}

export function activeSpeechDownload(locale: string): SpeechDownload | null {
  return running.get(languageOf(locale)) ?? null
}

export function speechInstallScheduled(locale: string, now = Date.now()): boolean {
  return (scheduledUntil.get(languageOf(locale)) ?? 0) > now
}

// The language reads ready or no longer needs the pending install.
export function clearScheduledInstall(locale: string): void {
  scheduledUntil.delete(languageOf(locale))
}

// Null while this language is already downloading or its scheduled install is pending.
export function startSpeechDownload(
  locale: string,
  run: (locale: string, onProgress: (fraction: number) => void) => Promise<SpeechDownloadOutcome>
): SpeechDownload | null {
  const key = languageOf(locale)
  if (running.has(key) || speechInstallScheduled(locale)) {
    return null
  }
  let fraction = 0
  const started: SpeechDownload = {
    locale,
    get fraction() {
      return fraction
    },
    done: run(locale, (next) => {
      fraction = next
    })
      .catch((): SpeechDownloadOutcome => 'failed')
      .then((outcome) => {
        running.delete(key)
        if (outcome === 'scheduled') {
          scheduledUntil.set(key, Date.now() + SCHEDULED_INSTALL_HOLD_MS)
        }
        return outcome
      })
  }
  running.set(key, started)
  return started
}
