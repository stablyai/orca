import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { geminiHookService } from './hook-service'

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

describe('local Gemini hook status and removal', () => {
  let home = ''
  let settingsPath = ''

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'gemini-local-hooks-'))
    mkdirSync(join(home, '.gemini'))
    settingsPath = join(home, '.gemini', 'settings.json')
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('ignores null and malformed hook entries in getStatus', () => {
    for (const payload of [
      { hooks: { BeforeAgent: [null] } },
      { hooks: { BeforeAgent: [{ hooks: 'bad' }] } },
      { hooks: { BeforeAgent: [{ hooks: [null, 42] }] } },
      { hooks: [] }
    ]) {
      writeFileSync(settingsPath, JSON.stringify(payload))
      expect(geminiHookService.getStatus()).toEqual({
        agent: 'gemini',
        state: 'not_installed',
        configPath: settingsPath,
        managedHooksPresent: false,
        detail: null
      })
    }
  })

  it('detects installed hooks alongside malformed entries and preserves them on remove', () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({ hooks: { BeforeAgent: [null, 'bad', { hooks: 'bad' }] } })
    )
    expect(geminiHookService.install()).toEqual({
      agent: 'gemini',
      state: 'installed',
      configPath: settingsPath,
      managedHooksPresent: true,
      detail: null
    })

    const installed = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(installed.hooks.BeforeAgent.slice(0, 3)).toEqual([null, 'bad', { hooks: 'bad' }])
    const managedBeforeAgent = installed.hooks.BeforeAgent.at(-1).hooks[0]
    const managedAfterTool = installed.hooks.AfterTool[0].hooks[0]

    writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          BeforeAgent: [null, 'bad', { hooks: 'bad' }, { hooks: [null, managedBeforeAgent] }],
          AfterAgent: [null, { hooks: 'bad' }, { hooks: [null, 42] }],
          AfterTool: [{ hooks: [null, managedAfterTool] }],
          BeforeTool: [null]
        }
      })
    )

    expect(geminiHookService.getStatus()).toEqual({
      agent: 'gemini',
      state: 'partial',
      configPath: settingsPath,
      managedHooksPresent: true,
      detail: 'Managed hook missing for events: AfterAgent, BeforeTool'
    })

    expect(geminiHookService.remove()).toEqual({
      agent: 'gemini',
      state: 'not_installed',
      configPath: settingsPath,
      managedHooksPresent: false,
      detail: null
    })

    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      hooks: {
        BeforeAgent: [null, 'bad', { hooks: 'bad' }, { hooks: [null] }],
        AfterAgent: [null, { hooks: 'bad' }, { hooks: [null, 42] }],
        AfterTool: [{ hooks: [null] }],
        BeforeTool: [null]
      }
    })
  })
})
