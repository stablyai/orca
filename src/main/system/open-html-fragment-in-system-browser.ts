import { app, shell } from 'electron'
import { win32 } from 'node:path'
import { launchExternalEditor } from '../external-editors/external-editor-launch'
import { isWindowsGuiExecutable } from '../external-editors/windows-gui-executable'
import { isUnconfirmedSystemDefaultOpen, openWithXdg } from '../system-default-open-path'

type HtmlFragmentOpenOutcome = 'opened' | 'unconfirmed' | 'failed'

export async function openHtmlFragmentInSystemBrowserWithOutcome(
  url: URL
): Promise<HtmlFragmentOpenOutcome> {
  // Electron's Linux openExternal resolves even when xdg-open exits with an error.
  if (process.platform === 'linux') {
    const errorMessage = await openWithXdg(url)
    if (errorMessage === '') {
      return 'opened'
    }
    return isUnconfirmedSystemDefaultOpen(errorMessage) ? 'unconfirmed' : 'failed'
  }
  if (process.platform !== 'win32') {
    await shell.openExternal(url.href)
    return 'opened'
  }
  // Windows shell.openExternal converts file URLs to filesystem paths and loses their hash.
  const { path: browser } = await app.getApplicationInfoForProtocol('https://')
  if (
    !/^[a-z]:[\\/]/i.test(browser) ||
    win32.normalize(browser).toLowerCase() === win32.normalize(process.execPath).toLowerCase() ||
    !(await isWindowsGuiExecutable(browser))
  ) {
    return 'failed'
  }
  // Use the user-selected browser's GUI executable directly, with a single URL argument.
  await launchExternalEditor({
    kind: 'executable',
    spawnCmd: browser,
    spawnArgs: [url.href],
    hideWindowsConsole: false
  })
  return 'opened'
}

export async function openHtmlFragmentInSystemBrowser(url: URL): Promise<boolean> {
  return (await openHtmlFragmentInSystemBrowserWithOutcome(url)) === 'opened'
}
