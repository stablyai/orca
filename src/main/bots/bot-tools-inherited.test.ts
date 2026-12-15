import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { botToolNameTaken, inheritedTools, type BotToolsHome } from './bot-tools-host'
import { formatBotTools } from '../../cli/bots/bot-tools'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function openCodeHome(folder: string, configHome: string, inline?: string): BotToolsHome {
  return {
    botId: 'bot',
    folder,
    signInFolder: folder,
    otherBotFolders: [],
    agent: 'opencode',
    env: {
      XDG_CONFIG_HOME: configHome,
      ...(inline === undefined ? {} : { OPENCODE_CONFIG_CONTENT: inline })
    }
  }
}

describe('inherited OpenCode tools', () => {
  it('lists enabled user, project and inline servers and rejects their names', async () => {
    const folder = tempDir('opencode-bot-folder-')
    const configHome = tempDir('opencode-config-')
    mkdirSync(join(configHome, 'opencode'), { recursive: true })
    writeFileSync(
      join(configHome, 'opencode', 'opencode.json'),
      JSON.stringify({
        mcp: {
          servers: {
            user: { type: 'remote', url: 'https://user.example' },
            'user-off': { type: 'remote', url: 'https://off.example', disabled: true },
            unreadable: {
              type: 'remote',
              url: 'https://unreadable.example',
              headers: { Authorization: '{env:TOKEN}' }
            },
            bridge: {
              type: 'local',
              command: ['orca', 'mcp', 'connect'],
              environment: { ORCA_USER_DATA_PATH: '/tmp/orca' }
            }
          }
        }
      })
    )
    writeFileSync(
      join(folder, 'opencode.json'),
      JSON.stringify({
        mcp: {
          project: { type: 'local', command: ['project-mcp'], enabled: true },
          'project-off': { type: 'local', command: ['off-mcp'], enabled: false }
        }
      })
    )
    const home = openCodeHome(
      folder,
      configHome,
      JSON.stringify({
        mcp: {
          servers: {
            inline: { type: 'remote', url: 'https://inline.example' },
            'inline-off': { type: 'remote', url: 'https://inline-off.example', disabled: true }
          }
        }
      })
    )

    expect((await inheritedTools(home)).map((tool) => tool.name).sort()).toEqual([
      'inline',
      'project',
      'unreadable',
      'user'
    ])
    expect((await botToolNameTaken(home, 'user'))?.data.botFailure.code).toBe(
      'toolNameTakenByAgent'
    )
    expect((await botToolNameTaken(home, 'unreadable'))?.data.botFailure.code).toBe(
      'toolNameTakenByAgent'
    )
    expect(await botToolNameTaken(home, 'user-off')).toBeNull()
    expect(await botToolNameTaken(home, 'inline-off')).toBeNull()
    expect(formatBotTools({ agent: 'opencode', own: [], inherited: [{ name: 'user' }] })).toContain(
      '1 more from your OpenCode: user'
    )
  })
})
