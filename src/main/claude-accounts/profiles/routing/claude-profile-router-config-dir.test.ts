import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ClaudeConfigDirs } from '../../../../shared/agent-accounts/claude/claude-config-dirs'
import { ClaudeProfileRouter } from './claude-profile-router'

let root: string | undefined

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function systemDefaultRouter(claudeConfigDirs: ClaudeConfigDirs | undefined, env = {}) {
  root ??= mkdtempSync(join(tmpdir(), 'orca-claude-router-config-dir-'))
  return new ClaudeProfileRouter({
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env,
    getSettings: () => ({
      claudeManagedAccounts: [],
      activeClaudeManagedAccountId: null,
      agentStatusHooksEnabled: false,
      disabledTuiAgents: [],
      claudeConfigDirs
    })
  })
}

describe('System default config folder', () => {
  it('launches System default with the chosen folder as the user’s own CLAUDE_CONFIG_DIR', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-router-config-dir-'))
    const personal = join(root, 'home', '.claude-personal')
    mkdirSync(personal, { recursive: true })
    const chosen = systemDefaultRouter({ systemDefault: personal }, { CLAUDE_CONFIG_DIR: '/x' })
    const env = chosen.terminalEnv()
    expect(env.CLAUDE_CONFIG_DIR).toBe(personal)
    // The shell function restores this on System default; an injected marker would hide it.
    expect(env.ORCA_CLAUDE_USER_CONFIG_DIR).toBe(personal)
    expect(env.ORCA_CLAUDE_INJECTED_CONFIG_DIR).toBeUndefined()
    expect(chosen.systemDefaultHome()).toBe(personal)
    expect((await chosen.prepareLaunch()).envPatch).toMatchObject({ CLAUDE_CONFIG_DIR: personal })
  })

  it('refuses a launch when the chosen folder is missing instead of using another', async () => {
    const router = systemDefaultRouter({ systemDefault: '/nonexistent/.claude-personal' })
    await expect(router.prepareLaunch()).rejects.toThrow()
  })
})
