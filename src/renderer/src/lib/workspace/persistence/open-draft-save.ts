import { flushPureClientDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-freeze-controller'

let flushSessionWriteOrThrow = (): Promise<void> => Promise.reject(new Error('No session is open'))

export function registerSessionWriteFlush(flushOrThrow: () => Promise<void>): void {
  flushSessionWriteOrThrow = flushOrThrow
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
