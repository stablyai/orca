import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentHookTarget } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { localDiskSftp } from './remote/local-disk-sftp.test-fixture'
import { installRemoteManagedAgentHooks } from './remote-managed-hook-installers'

const JSON_SAVE = '{"mine":true}'
const TOML_SAVE = 'mine = true\n'

const SETTINGS: readonly [AgentHookTarget, string, string][] = [
  ['cursor', '.cursor/hooks.json', JSON_SAVE],
  ['command-code', '.commandcode/settings.json', JSON_SAVE],
  ['copilot', '.copilot/hooks/orca.json', JSON_SAVE],
  ['grok', '.grok/hooks/orca-status.json', JSON_SAVE],
  ['devin', '.config/devin/config.json', JSON_SAVE],
  ['zcode', '.zcode/cli/config.json', JSON_SAVE],
  ['zcode', '.zcode/cli/setting.json', JSON_SAVE],
  ['kiro', '.kiro/agents/mine.json', JSON_SAVE],
  ['kimi', '.kimi-code/config.toml', TOML_SAVE],
  ['jcode', '.jcode/config.toml', TOML_SAVE],
  ['dsh', '.dsh/cordis.patch.yml', '- op: add\n  path: /mine\n  value: 1\n']
]

describe.skipIf(process.platform === 'win32')('a save made while Orca installs hooks', () => {
  let home: string

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'orca-hook-install-save-')))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  async function installWhileSaving(agent: AgentHookTarget, path: string, saves: string[]) {
    const settings = join(home, path)
    mkdirSync(dirname(settings), { recursive: true })
    writeFileSync(settings, path.endsWith('.json') ? '{}' : '')
    const sftp = localDiskSftp({
      home,
      onBeforeWrite: (staged) => {
        const save = dirname(staged) === dirname(settings) ? saves.shift() : undefined
        if (save !== undefined) {
          writeFileSync(settings, save)
        }
      }
    })
    const [status] = await installRemoteManagedAgentHooks(sftp, home, { agents: [agent] })
    return { state: status.state, text: readFileSync(settings, 'utf8') }
  }

  it.each(SETTINGS)('survives next to the hooks of %s in %s', async (agent, path, save) => {
    const { state, text } = await installWhileSaving(agent, path, [save])

    expect(state).not.toBe('error')
    expect(text).toContain('mine')
    expect(text).toContain('agent-hooks')
  })

  it.each(SETTINGS)(
    'is an error, not a loss, when %s keeps changing %s',
    async (agent, path, save) => {
      const saves = [1, 2, 3, 4, 5, 6].map((n) => save + '\n'.repeat(n))
      const { state, text } = await installWhileSaving(agent, path, saves)

      expect(state).toBe('error')
      expect(text.trim()).toBe(save.trim())
    }
  )
})
