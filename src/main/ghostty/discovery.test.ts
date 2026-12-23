import type * as nodeFs from 'node:fs/promises'
import type * as nodeOs from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'

const existingFiles = new Set<string>()

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof nodeOs>()),
  homedir: () => 'C:\\Users\\me',
  platform: () => 'win32'
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof nodeFs>()),
  stat: async (filePath: string) => {
    if (!existingFiles.has(filePath)) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    return { isFile: () => true }
  }
}))

import { findGhosttyConfigPaths, getGhosttyConfigPaths } from './discovery'

const LOCAL_CONFIG = 'C:\\Users\\me\\AppData\\Local\\ghostty\\config.ghostty'
const LOCAL_LEGACY_CONFIG = 'C:\\Users\\me\\AppData\\Local\\ghostty\\config'
const ROAMING_CONFIG = 'C:\\Users\\me\\AppData\\Roaming\\ghostty\\config.ghostty'

function stubWindowsAppData(): void {
  vi.stubEnv('XDG_CONFIG_HOME', '')
  vi.stubEnv('APPDATA', 'C:\\Users\\me\\AppData\\Roaming')
  vi.stubEnv('LOCALAPPDATA', 'C:\\Users\\me\\AppData\\Local')
}

afterEach(() => {
  vi.unstubAllEnvs()
  existingFiles.clear()
})

it('looks under LOCALAPPDATA, legacy config first so config.ghostty overrides it, as in Ghostty', () => {
  stubWindowsAppData()

  expect(getGhosttyConfigPaths()).toEqual([LOCAL_LEGACY_CONFIG, LOCAL_CONFIG])
})

it('prefers XDG_CONFIG_HOME on Windows', () => {
  vi.stubEnv('XDG_CONFIG_HOME', 'D:\\cfg')
  vi.stubEnv('LOCALAPPDATA', 'C:\\Users\\me\\AppData\\Local')

  expect(getGhosttyConfigPaths()).toEqual([
    'D:\\cfg\\ghostty\\config',
    'D:\\cfg\\ghostty\\config.ghostty'
  ])
})

it('still finds a Windows config kept only under APPDATA', async () => {
  stubWindowsAppData()
  existingFiles.add(ROAMING_CONFIG)

  await expect(findGhosttyConfigPaths()).resolves.toEqual([ROAMING_CONFIG])
})

it('ignores the APPDATA config when LOCALAPPDATA has one', async () => {
  stubWindowsAppData()
  existingFiles.add(LOCAL_CONFIG)
  existingFiles.add(ROAMING_CONFIG)

  await expect(findGhosttyConfigPaths()).resolves.toEqual([LOCAL_CONFIG])
})
