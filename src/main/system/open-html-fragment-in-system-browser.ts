import { app, shell } from 'electron'
import { win32 } from 'node:path'
import { launchExternalEditor } from '../external-editors/external-editor-launch'
import { isWindowsGuiExecutable } from '../external-editors/windows-gui-executable'
import { openWithXdg } from '../system-default-open-path'

export async function openHtmlFragmentInSystemBrowser(url: URL): Promise<boolean> {
  // Electron's Linux openExternal resolves even when xdg-open exits with an error.
  if (process.platform === 'linux') {
    return (await openWithXdg(url)) === ''
  }
  if (process.platform !== 'win32') {
    await shell.openExternal(url.href)
    return true
  }
  // Windows shell.openExternal converts file URLs to filesystem paths and loses their hash.
  const { path: browser } = await app.getApplicationInfoForProtocol('https://')
  if (
    !/^[a-z]:[\\/]/i.test(browser) ||
    win32.normalize(browser).toLowerCase() === win32.normalize(process.execPath).toLowerCase() ||
    !(await isWindowsGuiExecutable(browser))
  ) {
    return false
  }
  // Use the user-selected browser's GUI executable directly, with a single URL argument.
  await launchExternalEditor({
    kind: 'executable',
    spawnCmd: browser,
    spawnArgs: [url.href],
    hideWindowsConsole: false
  })
  return true
}
