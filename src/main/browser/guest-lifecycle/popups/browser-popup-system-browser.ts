import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import { safeOrigin } from '../browser-event-origin'
import { openExternalUrl } from '../../../external-browsers/open-external-url'

/** The OS browser takes the foreground, so callers pass only a non-server desktop user's click. */
export function openPopupInSystemBrowser(
  externalUrl: string,
  onOpened: (origin: string) => void
): void {
  const origin = safeOrigin(externalUrl)
  // Redact Kagi's bearer token first, and report success only after the OS handoff resolves.
  void openExternalUrl(redactKagiSessionToken(externalUrl)).then(
    () => onOpened(origin),
    (error: unknown) => {
      console.warn('[browser-manager] failed to open link in system browser', {
        origin,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  )
}
