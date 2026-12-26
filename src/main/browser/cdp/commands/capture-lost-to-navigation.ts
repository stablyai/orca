import type { WebContents } from 'electron'

export class CaptureLostToNavigationError extends Error {
  constructor() {
    super('The page navigated before its screenshot was taken.')
  }
}

/** Chromium never answers a capture that is pending when a new page commits, so stop waiting for it then. */
export function rejectWhenPageNavigates<T>(
  webContents: WebContents,
  capture: Promise<T>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onNavigate = (): void => reject(new CaptureLostToNavigationError())
    webContents.once('did-navigate', onNavigate)
    const stopWatching = (): void => void webContents.off('did-navigate', onNavigate)
    capture.then(resolve, reject)
    capture.then(stopWatching, stopWatching)
  })
}
