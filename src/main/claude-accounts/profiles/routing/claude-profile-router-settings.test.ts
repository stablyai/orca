import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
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

function setUp(activeId: string | null, setupFinishes = false, ids = ['a', 'b']) {
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: ids.map(account),
    activeClaudeManagedAccountId: activeId,
    activeClaudeManagedAccountIdsByRuntime: undefined,
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
  const userHome = join(root, 'personal')
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  const homes = ids.map((id) => {
    const profile = describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
    mkdirSync(profile.home, { recursive: true })
    writeFileSync(
      claudeProfileMarkerPath(profile),
      JSON.stringify({ version: 1, accountId: id, runtime: 'host' })
    )
    return profile.home
  })
  const jobs: string[] = []
  /** Accounts each settings job synced, in order. */
  const synced: string[][] = []
  const failNext = { settings: false }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome,
    env: {},
    // Settings jobs run in-process; account setup is a stand-in.
    runSetup: async (job) => {
      jobs.push(job.kind)
      if (job.kind === 'settings') {
        synced.push(job.profiles.map((profile) => profile.accountId))
        if (failNext.settings) {
          failNext.settings = false
          throw new Error('worker exited')
        }
        return runClaudeProfileJob(job)
      }
      return setupFinishes
        ? { outcome: 'prepared', surfaces: {}, warnings: [] }
        : new Promise(() => {})
    },
    refreshWaitMs: setupFinishes ? 5_000 : 1
  })
  const editBase = (value: unknown) =>
    writeFileSync(join(userHome, '.claude', 'settings.json'), JSON.stringify(value))
  const profileSettings = (home: string): unknown =>
    JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))
  const profile = (id: string) =>
    describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
  return { router, homes, editBase, profileSettings, jobs, synced, failNext, profile, userHome }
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

it('runs no settings pass for launches while ~/.claude is unchanged', async () => {
  const { router, editBase, jobs } = setUp('a', true)
  editBase({ model: 'opus' })
  await router.settings.syncAll()
  jobs.length = 0
  for (let launch = 0; launch < 3; launch++) {
    await router.prepareLaunch()
  }
  expect(jobs).toEqual(['setup', 'setup', 'setup'])
})

it('keeps the launch fast path while another account folder is broken', async () => {
  const { router, homes, editBase, jobs } = setUp('a', true)
  rmSync(homes[1], { recursive: true })
  editBase({ model: 'opus' })
  await router.settings.syncAll()
  jobs.length = 0
  for (let launch = 0; launch < 3; launch++) {
    await router.prepareLaunch()
  }
  expect(jobs).toEqual(['setup', 'setup', 'setup'])
})

it('never writes through an account folder that was swapped for a link', async () => {
  const { router, editBase } = setUp(null)
  const outside = join(root, 'outside')
  renameSync(join(root, 'claude-profiles', 'a'), outside)
  symlinkSync(outside, join(root, 'claude-profiles', 'a'), 'junction')
  writeFileSync(join(outside, 'home', 'settings.json'), '{"keep":true}')
  editBase({ model: 'sonnet' })
  await router.settings.syncAll()
  expect(JSON.parse(readFileSync(join(outside, 'home', 'settings.json'), 'utf8'))).toEqual({
    keep: true
  })
})

it('resyncs a launch when settings.json returns to an earlier version with the same stamp', async () => {
  const { router, homes, editBase, profileSettings, userHome, profile } = setUp(null)
  const base = join(userHome, '.claude', 'settings.json')
  // Whole seconds, so the second write can carry exactly the same stamp.
  const time = new Date('2026-01-01T00:00:00Z')
  editBase({ permissions: { deny: ['Artifact'] } })
  utimesSync(base, time, time)
  await router.settings.current(profile('a'))
  editBase({ permissions: { deny: [] } })
  await router.settings.syncAll()
  // Back to the first content, size and times.
  editBase({ permissions: { deny: ['Artifact'] } })
  utimesSync(base, time, time)
  await router.settings.current(profile('a'))
  expect(profileSettings(homes[0])).toEqual({ permissions: { deny: ['Artifact'] } })
})

it('forgets a removed account, so a folder made again under its id is synced', async () => {
  const { router, homes, editBase, profileSettings, profile } = setUp(null)
  editBase({ enableArtifact: false })
  await router.settings.syncAll()
  await router.settings.forget('a')
  writeFileSync(join(homes[0], 'settings.json'), '{}')
  await router.settings.current(profile('a'))
  expect(profileSettings(homes[0])).toEqual({ enableArtifact: false })
})

it('syncs at launch after a full pass failed, even if an earlier pass succeeded', async () => {
  const { router, homes, editBase, profileSettings, failNext, profile } = setUp(null)
  editBase({ model: 'opus' })
  await router.settings.syncAll()
  editBase({ model: 'opus', enableArtifact: false })
  failNext.settings = true
  await router.settings.syncAll()
  await router.settings.current(profile('a'))
  expect(profileSettings(homes[0])).toEqual({ model: 'opus', enableArtifact: false })
})

it.each([3, 30])(
  'syncs each of %i accounts once for ten launches each during a full pass',
  async (n) => {
    const ids = Array.from({ length: n }, (_, index) => `acct${index}`)
    const { router, editBase, synced, profile } = setUp(null, false, ids)
    editBase({ enableArtifact: false })
    const launches = ids.flatMap((id) =>
      Array.from({ length: 10 }, () => router.settings.current(profile(id)))
    )
    await Promise.all([router.settings.syncAll(), ...launches])
    expect(synced.flat().sort()).toEqual([...ids].sort())
  }
)
