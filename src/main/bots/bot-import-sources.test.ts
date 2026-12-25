import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findBotImportSources } from './bot-import-sources'

let home = ''

afterEach(() => rmSync(home, { recursive: true, force: true }))

function openClawWorkspace(folder: string, identity: string): void {
  const workspace = join(home, '.openclaw', folder)
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, 'IDENTITY.md'), identity)
}

describe('OpenClaw IDENTITY.md names', () => {
  it('reads a filled Name line and skips an unfilled one', async () => {
    home = mkdtempSync(join(tmpdir(), 'bot-import-'))
    mkdirSync(join(home, '.openclaw', 'agents', 'main'), { recursive: true })
    mkdirSync(join(home, '.openclaw', 'agents', 'work'), { recursive: true })
    // OpenClaw's seeded template, every field still blank.
    openClawWorkspace(
      'workspace',
      '# IDENTITY.md - Who Am I?\n\n- **Name:**\n- **Creature:**\n- **Vibe:**\n'
    )
    openClawWorkspace('workspace-work', '# IDENTITY.md - Who Am I?\n\n- **Name:** Molty\n')

    const [source] = await findBotImportSources({ home, platform: 'linux', env: {} }, [])

    expect(source.bots.map((bot) => [bot.agent, bot.name])).toEqual([
      ['main', 'Main'],
      ['work', 'Molty']
    ])
  })
})

describe('Hermes Windows default home', () => {
  it('discovers %LOCALAPPDATA%\\hermes when HERMES_HOME is unset', async () => {
    home = mkdtempSync(join(tmpdir(), 'bot-import-'))
    const localAppData = join(home, 'AppData', 'Local')
    const hermesHome = join(localAppData, 'hermes')
    mkdirSync(hermesHome, { recursive: true })
    writeFileSync(join(hermesHome, 'SOUL.md'), '# soul\n')

    const sources = await findBotImportSources(
      { home, platform: 'win32', env: { LOCALAPPDATA: localAppData } },
      []
    )

    expect(sources.map((source) => source.app)).toEqual(['hermes'])
    expect(sources[0]?.bots.map((bot) => [bot.agent, bot.absolutePath])).toEqual([
      ['default', hermesHome]
    ])
  })

  it('keeps legacy ~/.hermes when LOCALAPPDATA\\hermes is absent', async () => {
    home = mkdtempSync(join(tmpdir(), 'bot-import-'))
    const localAppData = join(home, 'AppData', 'Local')
    mkdirSync(localAppData, { recursive: true })
    const hermesHome = join(home, '.hermes')
    mkdirSync(hermesHome, { recursive: true })
    writeFileSync(join(hermesHome, 'config.yaml'), 'name: legacy\n')

    const sources = await findBotImportSources(
      { home, platform: 'win32', env: { LOCALAPPDATA: localAppData } },
      []
    )

    expect(sources[0]?.bots[0]?.absolutePath).toBe(hermesHome)
  })

  it('treats a whitespace-only HERMES_HOME as unset, whatever the case of the names', async () => {
    home = mkdtempSync(join(tmpdir(), 'bot-import-'))
    const localAppData = join(home, 'AppData', 'Local')
    const hermesHome = join(localAppData, 'hermes')
    mkdirSync(hermesHome, { recursive: true })
    writeFileSync(join(hermesHome, 'SOUL.md'), '# soul\n')

    const sources = await findBotImportSources(
      { home, platform: 'win32', env: { LocalAppData: localAppData, Hermes_Home: '   ' } },
      []
    )

    expect(sources[0]?.bots[0]?.absolutePath).toBe(hermesHome)
  })
})
