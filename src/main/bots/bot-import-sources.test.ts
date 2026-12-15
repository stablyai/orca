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
