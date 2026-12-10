import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
