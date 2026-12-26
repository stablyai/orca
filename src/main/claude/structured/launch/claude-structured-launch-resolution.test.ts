import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  claudeProfileHistoryDirs,
  installClaudeProfileRouter
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { findClaudeAccount } from '../../../claude-accounts/selection/runtime-selection'
import { encodeClaudeProjectPaths } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { resolveClaudeLaunchPartFixture } from './claude-structured-launch-part.test-fixture'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, lstat: vi.fn(actual.lstat) }
})

const roots: string[] = []

afterEach(() => {
  installClaudeProfileRouter(undefined)
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('resumes the transcript a chat wrote before its first turn committed a handle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-first-turn-resume-'))
  roots.push(root)
  const accountHome = join(root, 'claude-home')
  const repo = join(root, 'repo')
  const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const link = join(root, 'repo-link')
  mkdirSync(repo)
  symlinkSync(repo, link, 'junction')
  // Claude files the transcript under realpath(cwd), which differs from a symlinked or macOS /var launch path.
  const bucket = join(
    accountHome,
    'projects',
    encodeClaudeProjectPaths(realpathSync.native(repo))[0]
  )
  mkdirSync(bucket, { recursive: true })
  writeFileSync(join(bucket, `${providerSessionId}.jsonl`), '{}\n')
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-first-turn-crash' })),
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
  }

  for (const cwd of [repo, link]) {
    const { launch } = await resolveClaudeLaunchPartFixture(record, { cwd, providerHandle: null })
    expect(launch.options.resume).toBe(providerSessionId)
    expect(launch.options.sessionId).toBeUndefined()
  }
})

it('never starts a taken-over conversation fresh before its first turn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-adopted-resume-'))
  roots.push(root)
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const selectedHome = join(root, 'selected')
  const otherHome = join(root, 'data', 'claude-profiles', 'other', 'home')
  const bucket = encodeClaudeProjectPaths(realpathSync.native(repo))[0]
  for (const home of [selectedHome, otherHome]) {
    mkdirSync(join(home, 'projects', bucket), { recursive: true })
  }
  installClaudeProfileRouter(
    new ClaudeProfileRouter({
      getSettings: () => ({
        claudeManagedAccounts: [],
        activeClaudeManagedAccountId: null,
        disabledTuiAgents: [],
        agentStatusHooksEnabled: false
      }),
      dataRoot: join(root, 'data'),
      userHome: root,
      env: { CLAUDE_CONFIG_DIR: selectedHome }
    })
  )
  const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const handle = claudeProviderHandle(providerSessionId, null)
  const link = (linkId: string, origin: 'created' | 'adopted' | 'resumed', fence: number) => ({
    linkId,
    origin,
    handle,
    mintedAtFence: fence,
    observedAt: fence
  })
  const adopted = link('link-1', 'adopted', 1)
  const resolve = (providerHandleChain: ReturnType<typeof link>[]) =>
    resolveClaudeLaunchPartFixture(
      {
        ...agentSessionRecordFixture(agentSessionLeaseFixture()),
        providerHandleChain,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: otherHome }
      },
      { cwd: repo, providerHandle: handle }
    )
  const transcript = join(otherHome, 'projects', bucket, `${providerSessionId}.jsonl`)
  writeFileSync(transcript, '{}\n')

  // The second chain is the same chat reopened: each start appends a resume without a leaf.
  for (const chain of [[adopted], [adopted, link('link-2', 'resumed', 2)]]) {
    await expect(resolve(chain)).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
  }

  // In no account, Claude itself must refuse the resume.
  rmSync(transcript)
  const missing = await resolve([adopted])
  expect(missing.launch.options.resume).toBe(providerSessionId)

  const ordinary = await resolve([link('link-1', 'created', 1), link('link-2', 'resumed', 2)])
  expect(ordinary.launch.options.sessionId).toBe(providerSessionId)
})

it('uses System default without creating folders for an unsaved or wrong-runtime host selection while keeping sign-in and history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-unsaved-host-selection-'))
  roots.push(root)
  const dataRoot = join(root, 'data')
  const userHome = join(root, 'home')
  const orphanProjects = join(dataRoot, 'claude-profiles', 'old-orphan', 'home', 'projects')
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  mkdirSync(orphanProjects, { recursive: true })
  const wslOnly = {
    id: 'wsl-only',
    email: 'wsl@example.com',
    managedAuthPath: '/home/alice/.orca/claude-profiles/wsl-only',
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Ubuntu',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  const runSetup = vi.fn(async ({ profile }: { profile: { home: string } }) => {
    mkdirSync(profile.home, { recursive: true })
    writeFileSync(join(profile.home, '..', 'profile.json'), '{"version":1}\n')
    return { outcome: 'prepared' as const, surfaces: {}, warnings: [] }
  })
  const hostAcct = {
    ...wslOnly,
    id: 'host-acct',
    email: 'host@example.com',
    managedAuthPath: join(dataRoot, 'claude-profiles', 'host-acct', 'home'),
    managedAuthRuntime: 'host' as const,
    wslDistro: undefined
  }
  let accounts: (typeof wslOnly | typeof hostAcct)[] = [wslOnly]
  let activeId = 'ghost'
  const router = new ClaudeProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: accounts,
      activeClaudeManagedAccountId: activeId,
      activeClaudeManagedAccountIdsByRuntime: { host: activeId, wsl: {} },
      disabledTuiAgents: [],
      agentStatusHooksEnabled: false
    }),
    dataRoot,
    userHome,
    env: {},
    runSetup
  })
  installClaudeProfileRouter(router)

  for (const invalidId of ['ghost', 'wsl-only']) {
    activeId = invalidId
    expect(router.selectedProfile()).toBeNull()
    const prep = await router.prepareLaunch()
    expect(prep.provenance).toBe('system')
    expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(router.terminalEnv().CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(existsSync(join(dataRoot, 'claude-profiles', invalidId, 'home'))).toBe(false)
  }
  expect(runSetup).not.toHaveBeenCalled()

  // Replacing the accounts array between lookups invalidates the index immediately; first doubled ID wins.
  activeId = 'host-acct'
  accounts = [hostAcct, { ...hostAcct, email: 'second@example.com' }]
  expect(router.selectedProfile()?.accountId).toBe('host-acct')
  expect(findClaudeAccount({ claudeManagedAccounts: accounts }, 'host-acct')?.email).toBe(
    'host@example.com'
  )
  accounts = [wslOnly]
  expect(router.selectedProfile()).toBeNull()
  accounts = [hostAcct]
  expect(router.selectedProfile()?.accountId).toBe('host-acct')

  // Controls: old unsaved folder history is still listed; provisional sign-in still sets up.
  expect(claudeProfileHistoryDirs('projects')).toContain(orphanProjects)
  const provisionalHome = await router.prepareAccount('signin-provisional', 'setup')
  expect(existsSync(provisionalHome)).toBe(true)
})

it('loads the a2ui plugin dir when the skill is delivered and the CLI takes plugin dirs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-a2ui-on-'))
  roots.push(root)
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const pluginDir = join(root, 'native-chat-a2ui')
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture()),
    provider: 'claude',
    providerHandleChain: []
  }
  const { launch } = await resolveClaudeLaunchPartFixture(
    record,
    {
      cwd: repo,
      providerHandle: null,
      a2ui: async () => ({ pluginDir, skillsRoot: join(pluginDir, 'skills') })
    },
    { cliFlags: { check: async () => 'supported' } }
  )
  expect(launch.options.plugins ?? []).toContainEqual({ type: 'local', path: pluginDir })
})

it('leaves the plugins out when no a2ui skill is delivered', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-a2ui-off-'))
  roots.push(root)
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture()),
    provider: 'claude',
    providerHandleChain: []
  }
  const { launch } = await resolveClaudeLaunchPartFixture(record, {
    cwd: repo,
    providerHandle: null
  })
  expect(launch.options.plugins).toBeUndefined()
})
