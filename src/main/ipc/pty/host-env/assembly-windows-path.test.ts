import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as windowsEnvPath from '../../../pty/environment/windows-environment-path'
import { mergeWindowsPathSegments } from '../../../pty/environment/windows-path-segment-merge'
import { WINDOWS_SAFE_PATH_MAX_CHARS } from '../../../../shared/shell/launch/windows-path-budget'
import { buildPtyHostEnv } from './assembly'

const temps: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

it('strips legacy terminal shims before merging persisted Windows PATH so trailing dirs fit', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-host-env-path-'))
  temps.push(userDataPath)

  const legacyShim = 'C:\\Users\\dev\\AppData\\Local\\orca-terminal-attribution\\win32'
  const system = 'C:\\Windows\\System32'
  const trailingDir = 'C:\\Tools\\KeepMe\\bin'
  const fillerPrefix = 'C:\\Fill\\'
  const filler = `${fillerPrefix}${'x'.repeat(WINDOWS_SAFE_PATH_MAX_CHARS - system.length - trailingDir.length - fillerPrefix.length - 2)}`
  const persisted = [system, filler, trailingDir]

  vi.spyOn(windowsEnvPath, 'mergePersistedWindowsPath').mockImplementation((env, options) => {
    mergeWindowsPathSegments(env, persisted, 'win32', env, undefined, options?.excludedShimDirs)
  })

  const baseEnv: Record<string, string> = {
    SystemRoot: 'C:\\Windows',
    PATH: [legacyShim, system].join(';')
  }

  try {
    buildPtyHostEnv('pty-shim-budget', baseEnv, {
      isPackaged: false,
      userDataPath,
      selectedCodexHomePath: null,
      agentStatusHooksEnabled: false
    })
  } finally {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  }

  const entries = baseEnv.PATH.split(';')
  expect(entries).not.toContain(legacyShim)
  expect(entries).toContain(trailingDir)
})

it('captures ORCA_ATTRIBUTION_SHIM_DIR before stripping so Registry reintroduction is scrubbed before fit without re-exporting it', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-host-env-path-'))
  temps.push(userDataPath)

  const customShim = 'C:\\Custom\\LegacyShimDir'
  const system = 'C:\\Windows\\System32'
  const trailingDir = 'C:\\Tools\\KeepMe\\bin'
  const fillerPrefix = 'C:\\Fill\\'
  const filler = `${fillerPrefix}${'x'.repeat(WINDOWS_SAFE_PATH_MAX_CHARS - system.length - trailingDir.length - fillerPrefix.length - 2)}`
  const persisted = [system, customShim, filler, trailingDir]

  vi.spyOn(windowsEnvPath, 'mergePersistedWindowsPath').mockImplementation((env, options) => {
    mergeWindowsPathSegments(env, persisted, 'win32', env, undefined, options?.excludedShimDirs)
  })

  const baseEnv: Record<string, string> = {
    SystemRoot: 'C:\\Windows',
    ORCA_ATTRIBUTION_SHIM_DIR: customShim,
    PATH: [customShim, system].join(';')
  }

  try {
    buildPtyHostEnv('pty-custom-shim-budget', baseEnv, {
      isPackaged: false,
      userDataPath,
      selectedCodexHomePath: null,
      agentStatusHooksEnabled: false
    })
  } finally {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  }

  expect(baseEnv.ORCA_ATTRIBUTION_SHIM_DIR).toBeUndefined()
  const entries = baseEnv.PATH.split(';')
  expect(entries).not.toContain(customShim)
  expect(entries).toContain(trailingDir)
})
