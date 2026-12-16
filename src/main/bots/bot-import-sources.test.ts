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

function hermesProfile(folder: string): void {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'config.yaml'), 'model: default\n')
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
  it('discovers bots in %LOCALAPPDATA%\\hermes when HERMES_HOME is unset on Windows', async () => {
    home = mkdtempSync(join(tmpdir(), 'bot-import-'))
    const localAppData = join(home, 'AppData', 'Local')
    const hermesRoot = join(localAppData, 'hermes')
    hermesProfile(hermesRoot)
    hermesProfile(join(hermesRoot, 'profiles', 'work'))

    const sources = await findBotImportSources(
      { home, platform: 'win32', env: { LOCALAPPDATA: localAppData } },
      []
    )
    const hermesSource = sources.find((source) => source.app === 'hermes')

    expect(hermesSource?.bots.map((bot) => [bot.agent, bot.absolutePath])).toEqual([
      ['default', hermesRoot],
      ['work', join(hermesRoot, 'profiles', 'work')]
    ])
  })

  it('prefers %LOCALAPPDATA%\\hermes over ~/.hermes when both exist on Windows', async () => {
    home = mkdtempSync(join(tmpdir(), 'bot-import-'))
    const localAppData = join(home, 'AppData', 'Local')
    const localAppDataHermes = join(localAppData, 'hermes')
    hermesProfile(localAppDataHermes)
    hermesProfile(join(home, '.hermes'))

    const sources = await findBotImportSources(
      { home, platform: 'win32', env: { LOCALAPPDATA: localAppData } },
      []
    )
    const hermesSource = sources.find((source) => source.app === 'hermes')

    expect(hermesSource?.bots.map((bot) => bot.absolutePath)).toEqual([localAppDataHermes])
  })

  it('falls back to ~/.hermes on Windows when %LOCALAPPDATA%\\hermes does not exist', async () => {
    home = mkdtempSync(join(tmpdir(), 'bot-import-'))
    const localAppData = join(home, 'AppData', 'Local')
    const dotfolderHermes = join(home, '.hermes')
    hermesProfile(dotfolderHermes)

    const sources = await findBotImportSources(
      { home, platform: 'win32', env: { LOCALAPPDATA: localAppData } },
      []
    )
    const hermesSource = sources.find((source) => source.app === 'hermes')

    expect(hermesSource?.bots.map((bot) => bot.absolutePath)).toEqual([dotfolderHermes])
  })

  it('keeps HERMES_HOME authoritative over %LOCALAPPDATA%\\hermes on Windows', async () => {
    home = mkdtempSync(join(tmpdir(), 'bot-import-'))
    const localAppData = join(home, 'AppData', 'Local')
    const customRoot = join(home, 'custom-hermes')
    hermesProfile(join(localAppData, 'hermes'))
    hermesProfile(join(customRoot, 'profiles', 'work'))

    const sources = await findBotImportSources(
      {
        home,
        platform: 'win32',
        env: {
          LOCALAPPDATA: localAppData,
          HERMES_HOME: join(customRoot, 'profiles', 'work')
        }
      },
      []
    )
    const hermesSource = sources.find((source) => source.app === 'hermes')

    expect(hermesSource?.bots.map((bot) => [bot.agent, bot.absolutePath])).toEqual([
      ['work', join(customRoot, 'profiles', 'work')]
    ])
  })
})
