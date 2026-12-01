import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { claudeProfileMarkerPath, describeClaudeProfile } from '../claude-profile-paths'
import { runClaudeProfileJob } from '../setup/claude-profile-setup-job'
import { ClaudeProfileRouter, type ClaudeProfileRouterSettings } from './claude-profile-router'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-profile-router-settings-'))
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const account = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.com`,
  managedAuthPath: join(root, 'claude-profiles', id),
  authMethod: 'subscription-oauth',
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})

function setUp(activeId: string | null) {
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: [account('a'), account('b')],
    activeClaudeManagedAccountId: activeId,
    activeClaudeManagedAccountIdsByRuntime: undefined,
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
  const userHome = join(root, 'personal')
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  const homes = ['a', 'b'].map((id) => {
    const profile = describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
    mkdirSync(profile.home, { recursive: true })
    writeFileSync(claudeProfileMarkerPath(profile), '{}')
    return profile.home
  })
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome,
    env: {},
    // Settings jobs run in-process; account setup never finishes inside the launch wait.
    runSetup: (job) => (job.kind === 'settings' ? runClaudeProfileJob(job) : new Promise(() => {})),
    refreshWaitMs: 1
  })
  const editBase = (value: unknown) =>
    writeFileSync(join(userHome, '.claude', 'settings.json'), JSON.stringify(value))
  const profileSettings = (home: string): unknown =>
    JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))
  return { router, homes, editBase, profileSettings }
}

it('syncs every account folder while System default is selected', async () => {
  const { router, homes, editBase, profileSettings } = setUp(null)
  editBase({ enableArtifact: false })
  await router.settings.syncAll()
  expect(homes.map(profileSettings)).toEqual([{ enableArtifact: false }, { enableArtifact: false }])
})

it('launches with current settings even when the account refresh outlasts the wait', async () => {
  const { router, homes, editBase, profileSettings } = setUp('a')
  editBase({ permissions: { deny: ['Artifact'] } })
  await router.prepareLaunch()
  expect(profileSettings(homes[0])).toEqual({ permissions: { deny: ['Artifact'] } })
})
