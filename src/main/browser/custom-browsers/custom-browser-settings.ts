import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { writePluginFileAtomically } from '../../plugins/installation/plugin-atomic-file-write'
import { validateCustomBrowsers } from './custom-browser-launch'
import type { CustomBrowser } from '../../../shared/browser/navigation/custom-browser'

// Executable configuration belongs only to this desktop, never to a paired runtime's settings.
function settingsPath(): string {
  return join(app.getPath('userData'), 'custom-browsers.json')
}

export async function readCustomBrowsers(): Promise<CustomBrowser[]> {
  try {
    return validateCustomBrowsers(JSON.parse(await readFile(settingsPath(), 'utf8')))
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

export async function saveCustomBrowsers(value: unknown): Promise<CustomBrowser[]> {
  const browsers = validateCustomBrowsers(value)
  await writePluginFileAtomically(settingsPath(), JSON.stringify(browsers, null, 2), {
    mode: 0o600
  })
  return browsers
}
