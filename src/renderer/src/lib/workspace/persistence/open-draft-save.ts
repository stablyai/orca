import { flushPureClientDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-overlay-flush'

let flushSessionWriteOrThrow = (): Promise<void> => Promise.reject(new Error('No session is open'))

let resendUnkept = (): Promise<void> => Promise.resolve()

export function registerSessionWriteFlush(
  flushOrThrow: () => Promise<void>,
  resend?: () => Promise<void>
): void {
  flushSessionWriteOrThrow = flushOrThrow
  resendUnkept = resend ?? (() => Promise.resolve())
}

/** Main holds a new tab now: a text it dropped before that goes again. */
export function resendDroppedDrafts(): void {
  void resendUnkept().catch((error: unknown) => {
    console.warn('[editor] could not save an unsaved text again', error)
  })
}

/** Every open tab's unsaved text is on disk when this resolves; rejects when one may not be. */
export async function saveOpenDraftsNow(): Promise<void> {
  const [reachedMain] = await Promise.all([
    flushPureClientDesktopOverlays(),
    flushSessionWriteOrThrow()
  ])
  if (!reachedMain) {
    throw new Error('Unsaved edits did not reach the saved session')
  }
  await window.api.session.flush({ unsavedTexts: true })
}
