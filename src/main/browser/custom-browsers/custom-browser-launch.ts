import { isAbsolute } from 'node:path'
import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { launchExternalEditor } from '../../external-editors/external-editor-launch'
import type { CustomBrowser } from '../../../shared/browser/navigation/custom-browser'

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !value.includes('\0')
}

export function validateCustomBrowsers(value: unknown): CustomBrowser[] {
  if (!Array.isArray(value) || value.length > 20) {
    throw new Error('Invalid custom browsers')
  }
  const ids = new Set<string>()
  return value.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('id' in entry) ||
      !('name' in entry) ||
      !('executable' in entry) ||
      !('args' in entry) ||
      !text(entry.id, 128) ||
      !entry.id ||
      ids.has(entry.id) ||
      !text(entry.name, 128) ||
      !entry.name.trim() ||
      !text(entry.executable, 4096) ||
      !isAbsolute(entry.executable) ||
      !Array.isArray(entry.args) ||
      entry.args.length > 32 ||
      !entry.args.every((arg: unknown) => text(arg, 4096))
    ) {
      throw new Error('Invalid custom browser name, executable path or arguments')
    }
    if (
      process.platform === 'win32' &&
      (!/^[a-z]:[\\/]/i.test(entry.executable) || !/\.exe$/i.test(entry.executable))
    ) {
      throw new Error('Choose an executable (.exe), not a shell script')
    }
    ids.add(entry.id)
    return { id: entry.id, name: entry.name.trim(), executable: entry.executable, args: entry.args }
  })
}

export async function openCustomBrowser(
  browsers: unknown,
  id: unknown,
  rawUrl: unknown
): Promise<void> {
  if (typeof rawUrl !== 'string') {
    throw new Error('Invalid browser URL')
  }
  const url = new URL(rawUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Invalid browser URL')
  }
  const browser = validateCustomBrowsers(browsers).find((candidate) => candidate.id === id)
  if (!browser) {
    throw new Error('Custom browser is unavailable. Check Settings > Browser.')
  }
  try {
    if (!(await stat(browser.executable)).isFile()) {
      throw new Error('Not an executable file')
    }
    await access(browser.executable, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
  } catch {
    throw new Error('Browser executable is unavailable. Check Settings > Browser.')
  }
  await launchExternalEditor({
    kind: 'executable',
    hideWindowsConsole: true,
    spawnCmd: browser.executable,
    spawnArgs: [...browser.args, url.href]
  })
}
