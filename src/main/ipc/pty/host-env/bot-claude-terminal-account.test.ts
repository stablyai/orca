import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { claudeProfileMarkerPath } from '../../../claude-accounts/profiles/claude-profile-paths'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { getPosixClaudeShellFunction } from '../../../../shared/shell/launch/agents/claude-shell-function'
import { claudeTerminalEnv } from './bot-claude-terminal-account'

const savedAccount = (id: string) => ({
  id,
  email: `${id}@example.test`,
  authMethod: 'subscription-oauth' as const,
  managedAuthPath: '/unused',
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})

const roots: string[] = []
afterEach(() => {
  installClaudeProfileRouter(undefined)
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  "runs a bot's terminal claude on the bot's account while the computer selects another",
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-bot-terminal-account-'))
    roots.push(root)
    // `shared` never signed in on its own: its login is the one in the user's default folder.
    const userDefault = join(root, 'user-claude')
    mkdirSync(userDefault)
    writeFileSync(
      join(userDefault, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'shared@example.test' } })
    )
    const settings: ClaudeProfileRouterSettings = {
      claudeManagedAccounts: [
        savedAccount('personal'),
        savedAccount('work'),
        savedAccount('shared')
      ],
      activeClaudeManagedAccountId: 'personal',
      activeClaudeManagedAccountIdsByRuntime: undefined,
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: root,
      userHome: join(root, 'user'),
      env: { CLAUDE_CONFIG_DIR: userDefault },
      runSetup: async ({ profile }) => {
        mkdirSync(profile.home, { recursive: true })
        writeFileSync(claudeProfileMarkerPath(profile), '{}')
        return { outcome: 'prepared', warnings: [], surfaces: {} }
      }
    })
    installClaudeProfileRouter(router)
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const capture = join(root, 'capture')
    const fakeClaude = join(bin, 'claude')
    writeFileSync(fakeClaude, `#!/bin/sh\nprintf '%s' "$CLAUDE_CONFIG_DIR" > "${capture}"\n`)
    chmodSync(fakeClaude, 0o755)

    // The env a terminal launch gets, run through the shell function that wraps a typed `claude`.
    const launchedHome = async (
      botAccountId: string | null,
      inherited: Record<string, string> = {}
    ): Promise<string> => {
      const env = {
        ...claudeTerminalEnv(inherited, { runtime: 'host' }, botAccountId),
        ...(await router.prepareLaunch(botAccountId)).envPatch
      }
      const run = spawnSync('/bin/sh', ['-c', `${getPosixClaudeShellFunction()}\nclaude`], {
        env: { ...env, HOME: root, PATH: `${bin}:/usr/bin:/bin` },
        encoding: 'utf8'
      })
      expect(run.stderr).toBe('')
      return readFileSync(capture, 'utf8')
    }

    expect(await launchedHome('work')).toBe(router.accountHome('work'))
    expect(await launchedHome(null)).toBe(router.accountHome('personal'))
    const stale = { CLAUDE_CONFIG_DIR: router.accountHome('personal') }
    expect(await launchedHome('shared', stale)).toBe(userDefault)
  }
)
