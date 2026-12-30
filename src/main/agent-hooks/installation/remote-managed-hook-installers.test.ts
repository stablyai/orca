import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

describe.skipIf(process.platform === 'win32')('user settings during a hook install', () => {
  let home: string

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'orca-hook-install-save-')))
  })

  afterEach(() => {
    vi.restoreAllMocks()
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

  it.each(SETTINGS)(
    'keeps a save made meanwhile next to the hooks of %s in %s',
    async (agent, path, save) => {
      const { state, text } = await installWhileSaving(agent, path, [save])

      expect(state).not.toBe('error')
      expect(text).toContain('mine')
      expect(text).toContain('agent-hooks')
    }
  )

  it.each(SETTINGS)(
    'is an error, not a loss, when %s keeps changing %s',
    async (agent, path, save) => {
      const saves = [1, 2, 3, 4, 5, 6].map((n) => save + '\n'.repeat(n))
      const { state, text } = await installWhileSaving(agent, path, saves)

      expect(state).toBe('error')
      expect(text.trim()).toBe(save.trim())
    }
  )

  it("leaves a file saved meanwhile at the path of Orca's own Kiro hooks alone", async () => {
    const hooksFile = join(home, '.kiro/hooks/orca-agent-status.json')
    const mine = '{"version":"v1","hooks":[{"name":"mine"}]}'
    const warn = vi.spyOn(console, 'warn').mockReturnValue()
    const sftp = localDiskSftp({
      home,
      onBeforeWrite: (staged) => {
        if (dirname(staged) === dirname(hooksFile)) {
          writeFileSync(hooksFile, mine)
        }
      }
    })

    const [status] = await installRemoteManagedAgentHooks(sftp, home, { agents: ['kiro'] })

    expect(readFileSync(hooksFile, 'utf8')).toBe(mine)
    expect(status.detail).toContain(hooksFile)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(hooksFile))
  })

  it.each<[AgentHookTarget, string, string]>([
    ['command-code', '.commandcode/settings.json', '{"hooks":{"Stop":{"command":"mine"}}}'],
    ['cursor', '.cursor/hooks.json', '{"hooks":{"stop":{"command":"mine"}}}'],
    ['devin', '.config/devin/config.json', '{"hooks":{"Stop":{"command":"mine"}}}'],
    ['droid', '.factory/settings.json', '{"hooks":{"Stop":"mine"}}'],
    ['grok', '.grok/hooks/orca-status.json', '{"hooks":[{"command":"mine"}]}'],
    ['zcode', '.zcode/cli/config.json', '{"hooks":{"events":{"Stop":"mine"}}}'],
    ['zcode', '.zcode/cli/config.json', '{"hooks":{"enabled":0}}']
  ])('leaves %s settings it does not understand alone', async (agent, path, mine) => {
    const settings = join(home, path)
    mkdirSync(dirname(settings), { recursive: true })
    writeFileSync(settings, mine)
    vi.spyOn(console, 'warn').mockReturnValue()

    const [status] = await installRemoteManagedAgentHooks(localDiskSftp({ home }), home, {
      agents: [agent]
    })

    expect(status).toMatchObject({ state: 'error', configPath: settings })
    expect(readFileSync(settings, 'utf8')).toBe(mine)
  })
})
