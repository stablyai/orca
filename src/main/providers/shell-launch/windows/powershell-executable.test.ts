import type * as FsPromises from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'

const fsMock = vi.hoisted(() => ({
  readdir: async (_dir: string): Promise<string[]> => [],
  stat: async (_path: string): Promise<{ isFile: () => boolean; size: number }> => {
    throw new Error('ENOENT')
  },
  readlink: async (_path: string): Promise<string> => {
    throw new Error('ENOENT')
  }
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readdir: vi.fn((dir: Parameters<typeof actual.readdir>[0]) => fsMock.readdir(String(dir))),
    stat: vi.fn((path: Parameters<typeof actual.stat>[0]) => fsMock.stat(String(path))),
    readlink: vi.fn((path: Parameters<typeof actual.readlink>[0]) => fsMock.readlink(String(path)))
  }
})

vi.mock('../../../windows/windows-native-registry', () => ({
  WINDOWS_REG_SZ: 'REG_SZ',
  WINDOWS_REG_EXPAND_SZ: 'REG_EXPAND_SZ',
  loadWindowsNativeRegistry: () => {
    throw new Error('native registry unavailable in test')
  }
}))
import {
  resolveWindowsPowerShellLaunch,
  type WindowsPowerShellResolveOptions
} from './powershell-executable'

const LOCAL = 'C:\\Users\\u\\AppData\\Local'
const INBOX = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

/** A Windows machine as directory listings, real files and Store alias links. */
function machine(layout: {
  dirs?: Record<string, string[]>
  files?: string[]
  aliases?: Record<string, string>
  path?: string
}): WindowsPowerShellResolveOptions {
  const files = new Set([INBOX, ...(layout.files ?? [])])
  return {
    platform: 'win32',
    env: {
      ProgramW6432: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      LOCALAPPDATA: LOCAL,
      USERPROFILE: 'C:\\Users\\u',
      SystemRoot: 'C:\\Windows',
      Path: layout.path ?? 'C:\\Windows\\System32'
    },
    listDirectory: (dir) => layout.dirs?.[dir] ?? [],
    isRealExecutable: (path) => files.has(path),
    resolveAppExecutionAlias: (path) => layout.aliases?.[path] ?? null,
    readAppPaths: () => []
  }
}

describe('resolveWindowsPowerShellLaunch', () => {
  it('searches install dirs before PATH, highest Program Files major first, preview last', () => {
    const options = machine({
      dirs: {
        'C:\\Program Files\\PowerShell': ['7', '8-preview'],
        'C:\\Program Files (x86)\\PowerShell': ['8']
      },
      files: [
        'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        'C:\\Program Files\\PowerShell\\8-preview\\pwsh.exe',
        'C:\\Program Files (x86)\\PowerShell\\8\\pwsh.exe',
        'C:\\tools\\pwsh.exe'
      ],
      path: 'C:\\tools'
    })
    expect(resolveWindowsPowerShellLaunch('powershell.exe', 'auto', options)).toBe(
      'C:\\Program Files (x86)\\PowerShell\\8\\pwsh.exe'
    )
  })
})
