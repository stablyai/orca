import type { WebContents } from 'electron'
import {
  getBrowserJavaScriptDialog,
  onBrowserJavaScriptDialogOpened
} from '../../guest-lifecycle/prompts/browser-javascript-dialogs'

/** Null once a JavaScript dialog is open: it pauses the page, which answers nothing until it closes. */
export async function unlessDialogOpens<T>(
  webContents: WebContents,
  work: () => Promise<T>
): Promise<T | null> {
  if (getBrowserJavaScriptDialog(webContents.id)) {
    return null
  }
  const { promise: opened, resolve } = Promise.withResolvers<null>()
  const stopWatching = onBrowserJavaScriptDialogOpened(webContents.id, () => resolve(null))
  try {
    return await Promise.race([work(), opened])
  } finally {
    stopWatching()
  }
}
