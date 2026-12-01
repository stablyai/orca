import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  claudeProfileHistoryDirs,
  claudeProfileHistoryDirsAsync,
  installClaudeObservedConfigDirs,
  installClaudeProfileRouter
} from './claude-profile-installed-router'
import { ClaudeProfileRouter, type ClaudeProfileRouterSettings } from './claude-profile-router'

let scratch: string

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'orca-claude-profile-router-'))
})

afterEach(() => {
  installClaudeProfileRouter(undefined)
  installClaudeObservedConfigDirs(undefined)
  rmSync(scratch, { recursive: true, force: true })
})

describe('claudeProfileHistoryDirsAsync', () => {
  it('excludes symlinked account history directories while keeping real account directories', async () => {
    const dataRoot = join(scratch, 'data')
    const userHome = join(scratch, 'user')
    const linkedAccountHome = join(dataRoot, 'claude-profiles', 'linked-account', 'home')
    const independentAccountHome = join(dataRoot, 'claude-profiles', 'independent-account', 'home')

    const userProjects = join(userHome, 'projects')
    const independentProjects = join(independentAccountHome, 'projects')
    mkdirSync(userProjects, { recursive: true })
    mkdirSync(linkedAccountHome, { recursive: true })
    mkdirSync(independentProjects, { recursive: true })
    symlinkSync(
      userProjects,
      join(linkedAccountHome, 'projects'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    const settings: ClaudeProfileRouterSettings = {
      claudeManagedAccounts: [],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: undefined,
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }
    installClaudeProfileRouter(
      new ClaudeProfileRouter({
        getSettings: () => settings,
        dataRoot,
        userHome,
        env: { CLAUDE_CONFIG_DIR: userHome }
      })
    )

    const expected = [userProjects, independentProjects]
    expect(claudeProfileHistoryDirs('projects')).toEqual(expected)
    expect(await claudeProfileHistoryDirsAsync('projects')).toEqual(expected)
  })
})
