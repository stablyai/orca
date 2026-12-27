import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createClaudeAccountRouting } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { claudeStateFile } from '../../sign-in/claude-account-folder'
import { prepareClaudeTerminalAccount } from './claude-terminal-account'
import { prepareHostAgentTerminalLaunch } from '../../../runtime/terminal/launch/host-agent-terminal-account'
import {
  CLAUDE_PINNED_CONFIG_DIR_ENV,
  CLAUDE_SESSION_ACCOUNT_ID_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'

afterEach(() => vi.unstubAllEnvs())

it('retains a terminal pin on resume and refuses removed or externally overridden credentials', async () => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC|CLAUDE)/i.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
  const root = await mkdtemp(join(tmpdir(), 'orca-terminal-account-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  const accounts = createClaudeAccountRouting().install(root, () => ({
    getRecord: () => null,
    pinLaunchDirectory: async () => {
      throw new Error('unused')
    }
  }))
  try {
    await writeFile(
      claudeStateFile(accounts.homeA.path),
      JSON.stringify({ oauthAccount: { emailAddress: 'a@example.test' } })
    )
    await writeFile(
      claudeStateFile(accounts.homeB.path),
      JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
    )
    await writeFile(join(root, '.claude.json'), JSON.stringify({ primaryApiKey: 'unrelated-key' }))
    const env = await prepareClaudeTerminalAccount('a')
    const launch = {
      command: 'claude --resume',
      launchAgent: 'claude' as const,
      env,
      launchConfig: { agentArgs: '', agentEnv: env }
    }
    const saved: typeof launch = JSON.parse(JSON.stringify(launch))
    accounts.select('b')
    expect((await prepareClaudeTerminalAccount('b')).CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    expect(env.CLAUDE_CONFIG_DIR).toBe(accounts.homeA.path)
    const workspace = {
      id: 'folder:demo',
      path: root,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    }
    const host = {
      prepareHostAgentLaunch: async () => {
        throw new Error('wrong global account')
      },
      hostLaunchEnvFor: () => ({ CLAUDE_CONFIG_DIR: accounts.homeB.path })
    }
    const resumed = await prepareHostAgentTerminalLaunch(workspace, saved, saved, host)
    expect(resumed.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeA.path)
    expect(resumed.launchConfig?.agentEnv).toMatchObject({
      [CLAUDE_PINNED_CONFIG_DIR_ENV]: accounts.homeA.path,
      [CLAUDE_SESSION_ACCOUNT_ID_ENV]: 'a'
    })
    const accountSettings = join(accounts.homeA.path, 'settings.json')
    await writeFile(
      accountSettings,
      JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'settings-credential' } })
    )
    await expect(prepareHostAgentTerminalLaunch(workspace, saved, saved, host)).rejects.toThrow(
      'external Anthropic credentials'
    )
    await rm(accountSettings)
    const wsl = { ...saved, cwd: String.raw`\\wsl$\Ubuntu\home\dev` }
    await expect(prepareHostAgentTerminalLaunch(workspace, wsl, wsl, host)).rejects.toThrow(
      'not available on this execution host'
    )
    const overridden = { ...saved, env: { ...env, ANTHROPIC_AUTH_TOKEN: 'external' } }
    await expect(
      prepareHostAgentTerminalLaunch(workspace, overridden, overridden, host)
    ).rejects.toThrow('external Anthropic credentials')
    accounts.removeAccount('a')
    await expect(prepareHostAgentTerminalLaunch(workspace, saved, saved, host)).rejects.toThrow()
  } finally {
    accounts.uninstall()
    await rm(root, { recursive: true, force: true })
  }
})
