import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ClaudeObservedConfigDirs
} from '../claude-accounts/profiles/routing/claude-observed-config-dirs'
import {
  installClaudeObservedConfigDirs,
  installClaudeProfileRouter
} from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-router'
import { CLAUDE_CLI_CONVERSATIONS } from './claude-cli-conversations'

describe('CLAUDE_CLI_CONVERSATIONS transcript import candidates', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'claude-import-candidates-'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  })

  afterEach(async () => {
    installClaudeProfileRouter(undefined)
    installClaudeObservedConfigDirs(undefined)
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it('includes shell and observed CLAUDE_CONFIG_DIR roots alongside managed profiles', async () => {
    const dataRoot = join(root, 'data')
    const managedWork = join(dataRoot, 'claude-profiles', 'work', 'home')
    const managedPersonal = join(dataRoot, 'claude-profiles', 'personal', 'home')
    const shellConfigDir = join(root, 'shell-claude')
    const settingsConfigDir = join(root, 'settings-claude')
    const observedConfigDir = join(root, 'observed-claude')

    await Promise.all([
      mkdir(managedWork, { recursive: true }),
      mkdir(managedPersonal, { recursive: true }),
      mkdir(join(observedConfigDir, 'projects', 'demo'), { recursive: true })
    ])

    const router = new ClaudeProfileRouter({
      getSettings: () => ({
        claudeManagedAccounts: [],
        activeClaudeManagedAccountId: null,
        agentStatusHooksEnabled: false,
        disabledTuiAgents: []
      }),
      dataRoot,
      env: { CLAUDE_CONFIG_DIR: shellConfigDir }
    })
    const observed = new ClaudeObservedConfigDirs(join(root, 'observed.json'), () => ({
      agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: settingsConfigDir } }
    }))
    observed.observeTranscriptPath(join(observedConfigDir, 'projects', 'demo', 'session.jsonl'))

    installClaudeProfileRouter(router)
    installClaudeObservedConfigDirs(observed)

    const candidates = await CLAUDE_CLI_CONVERSATIONS.transcriptImport!.accountHomeCandidates({
      settings: {},
      selectedAccountHome: { variable: 'CLAUDE_CONFIG_DIR', path: managedWork }
    })

    expect(candidates).toEqual([
      { variable: 'CLAUDE_CONFIG_DIR', path: managedWork },
      { variable: 'CLAUDE_CONFIG_DIR', path: resolve(shellConfigDir) },
      { variable: 'CLAUDE_CONFIG_DIR', path: join(homedir(), '.claude') },
      { variable: 'CLAUDE_CONFIG_DIR', path: settingsConfigDir },
      { variable: 'CLAUDE_CONFIG_DIR', path: resolve(observedConfigDir) },
      { variable: 'CLAUDE_CONFIG_DIR', path: managedPersonal }
    ])
  })

  it('falls back to process.env.CLAUDE_CONFIG_DIR when no router is installed', async () => {
    const envConfigDir = join(root, 'env-claude')
    const selectedHome = join(root, 'selected-claude')
    vi.stubEnv('CLAUDE_CONFIG_DIR', envConfigDir)

    const candidates = await CLAUDE_CLI_CONVERSATIONS.transcriptImport!.accountHomeCandidates({
      settings: {},
      selectedAccountHome: { variable: 'CLAUDE_CONFIG_DIR', path: selectedHome }
    })

    expect(candidates).toEqual([
      { variable: 'CLAUDE_CONFIG_DIR', path: selectedHome },
      { variable: 'CLAUDE_CONFIG_DIR', path: resolve(envConfigDir) },
      { variable: 'CLAUDE_CONFIG_DIR', path: join(homedir(), '.claude') }
    ])
  })
})
