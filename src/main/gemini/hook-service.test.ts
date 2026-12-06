import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { geminiHookService } from './hook-service'

describe('local Gemini hook install', () => {
  let home = ''
  let defaultSettingsPath = ''

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'gemini-local-hooks-'))
    defaultSettingsPath = join(home, '.gemini', 'settings.json')
    homedirMock.mockReturnValue(home)
    vi.stubEnv('GEMINI_CLI_HOME', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('installs managed hooks under an absolute GEMINI_CLI_HOME', () => {
    const override = join(home, 'gemini-home')
    const overrideSettings = join(override, '.gemini', 'settings.json')
    mkdirSync(join(override, '.gemini'), { recursive: true })
    writeFileSync(overrideSettings, JSON.stringify({ theme: 'Default' }))
    vi.stubEnv('GEMINI_CLI_HOME', override)

    expect(geminiHookService.install()).toMatchObject({
      state: 'installed',
      configPath: overrideSettings
    })
    const settings = JSON.parse(readFileSync(overrideSettings, 'utf8'))
    expect(settings).toMatchObject({ theme: 'Default' })
    expect(Object.keys(settings.hooks).sort()).toEqual([
      'AfterAgent',
      'AfterTool',
      'BeforeAgent',
      'BeforeTool'
    ])
    expect(existsSync(defaultSettingsPath)).toBe(false)
  })

  it('falls back to ~/.gemini when GEMINI_CLI_HOME is relative', () => {
    mkdirSync(join(home, '.gemini'), { recursive: true })
    writeFileSync(defaultSettingsPath, JSON.stringify({ theme: 'Default' }))
    vi.stubEnv('GEMINI_CLI_HOME', 'relative/gemini')

    expect(geminiHookService.install()).toMatchObject({
      state: 'installed',
      configPath: defaultSettingsPath
    })
    expect(existsSync(join(process.cwd(), 'relative', 'gemini', '.gemini'))).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('remote Gemini hook install', () => {
  let home = ''
  let settingsPath = ''
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'gemini-remote-hooks-'))
    mkdirSync(join(home, '.gemini'))
    settingsPath = join(home, '.gemini', 'settings.json')
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('re-merges onto a settings save that lands while Orca installs its hooks', async () => {
    writeFileSync(settingsPath, JSON.stringify({ theme: 'Default' }))
    let saved = false
    const racingSftp = localDiskSftp({
      onBeforeWrite: (path) => {
        // The user's save lands right before Orca publishes its staged settings file.
        if (!saved && path.startsWith(join(home, '.gemini', '.'))) {
          saved = true
          writeFileSync(settingsPath, JSON.stringify({ theme: 'Dark', mcpServers: { a: {} } }))
        }
      }
    })

    expect(await geminiHookService.installRemote(racingSftp, home)).toMatchObject({
      state: 'installed'
    })
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(settings).toMatchObject({ theme: 'Dark', mcpServers: { a: {} } })
    expect(Object.keys(settings.hooks).sort()).toEqual([
      'AfterAgent',
      'AfterTool',
      'BeforeAgent',
      'BeforeTool'
    ])
  })
})
