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
import { homedir, tmpdir } from 'node:os'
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
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '#shared/agent-accounts/claude/claude-profile-routing'
import { encodeClaudeProjectPaths } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { copyClaudeConversation } from '../../transcripts/claude-conversation-copy'
import * as claudeRewindTranscript from '../../transcripts/claude-rewind-transcript'
import { claudeSpawnEnvForLaunch } from './claude-launch-account'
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
    const { launch, env, inheritedEnvToDelete } = await resolveClaudeLaunchPartFixture(record, {
      cwd,
      providerHandle: null
    })
    expect(launch.options.resume).toBe(providerSessionId)
    expect(launch.options.sessionId).toBeUndefined()
    expect(launch.accountRecipe).toEqual({
      route: 'system',
      home: accountHome,
      configDir: accountHome
    })
    expect(inheritedEnvToDelete).not.toContain('CLAUDE_CONFIG_DIR')
    expect(
      claudeSpawnEnvForLaunch(env, launch.claudeConfigDir, launch.accountRecipe).CLAUDE_CONFIG_DIR
    ).toBe(accountHome)
  }

  // Control: routerless default Claude home stays unscoped (no explicit CLAUDE_CONFIG_DIR pin).
  const defaultHome = join(homedir(), '.claude')
  const defaultRecord = {
    ...record,
    sessionId: 'sess-routerless-default',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: defaultHome }
  }
  const defaultResult = await resolveClaudeLaunchPartFixture(defaultRecord, {
    cwd: repo,
    providerHandle: null
  })
  expect(defaultResult.launch.accountRecipe).toEqual({
    route: 'system',
    home: defaultHome,
    configDir: null
  })
  expect(
    claudeSpawnEnvForLaunch(
      defaultResult.env,
      defaultResult.launch.claudeConfigDir,
      defaultResult.launch.accountRecipe
    ).CLAUDE_CONFIG_DIR
  ).toBeUndefined()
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

it('pins checkpoint-free Claude worker-tip forks and their child launches to the source active account while keeping checkpointed UI forks on the selected account', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-worker-fork-account-pin-'))
  roots.push(root)
  const dataRoot = join(root, 'data')
  const userHome = join(root, 'home')
  const repo = join(root, 'repo')
  const systemHome = join(userHome, '.claude')
  const accountAHome = join(dataRoot, 'claude-profiles', 'acct-a', 'home')
  const accountBHome = join(dataRoot, 'claude-profiles', 'acct-b', 'home')
  mkdirSync(repo, { recursive: true })
  const bucket = encodeClaudeProjectPaths(realpathSync.native(repo))[0]
  for (const home of [systemHome, accountAHome, accountBHome]) {
    mkdirSync(join(home, 'projects', bucket), { recursive: true })
  }
  const makeAccount = (id: string, managedAuthPath: string) => ({
    id,
    email: `${id}@example.com`,
    managedAuthPath,
    managedAuthRuntime: 'host' as const,
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  })
  const accounts = [makeAccount('acct-a', accountAHome), makeAccount('acct-b', accountBHome)]
  const router = new ClaudeProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: accounts,
      activeClaudeManagedAccountId: 'acct-b',
      activeClaudeManagedAccountIdsByRuntime: { host: 'acct-b', wsl: {} },
      disabledTuiAgents: [],
      agentStatusHooksEnabled: false
    }),
    dataRoot,
    userHome,
    env: {},
    runSetup: async ({ profile }) => {
      mkdirSync(profile.home, { recursive: true })
      writeFileSync(join(profile.home, '..', 'profile.json'), '{"version":1}\n')
      return { outcome: 'prepared' as const, surfaces: {}, warnings: [] }
    }
  })
  installClaudeProfileRouter(router)

  // Parent transcript lives in account A while global selection is switched to account B.
  const parentProviderId = '11111111-1111-4111-8111-111111111111'
  const parentTranscript = join(accountAHome, 'projects', bucket, `${parentProviderId}.jsonl`)
  writeFileSync(parentTranscript, '{"type":"user","uuid":"u1","parentUuid":null}\n')

  const materializeCalls: {
    destinationDirectory?: string
    forkTip?: true
    checkpoint?: unknown
  }[] = []
  const materializeSpy = vi
    .spyOn(claudeRewindTranscript, 'materializeClaudeConversationTranscript')
    .mockImplementation(async (input) => {
      materializeCalls.push({
        destinationDirectory: input.destinationDirectory,
        forkTip: input.forkTip,
        checkpoint: input.checkpoint
      })
      const copiedId = input.checkpoint ? 'ui-fork-b' : 'worker-fork-a'
      const destDir = input.destinationDirectory ?? join(accountAHome, 'projects', bucket)
      const filePath = join(destDir, `${copiedId}.jsonl`)
      writeFileSync(filePath, '{"type":"user","uuid":"u1","parentUuid":null}\n')
      return {
        sessionId: copiedId,
        resumeCursor: 'u1',
        filePath,
        coverage: { unit: 'claude-entry', ids: ['u1'] }
      }
    })

  try {
    // 1. Checkpoint-free worker-tip fork copies into source worker's active account A.
    const workerCopy = await copyClaudeConversation(
      {
        identity: {
          sessionId: 'parent-worker-session',
          workspaceId: 'ws-1',
          hostId: 'local',
          agent: 'claude',
          providerHandle: claudeProviderHandle(parentProviderId, null)
        },
        targetSessionId: 'child-worker-session',
        providerSessionId: parentProviderId,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountAHome },
        title: 'Worker fork'
      },
      {}
    )
    expect(materializeCalls[0]?.forkTip).toBe(true)
    expect(materializeCalls[0]?.destinationDirectory).toBe(join(accountAHome, 'projects', bucket))
    expect(workerCopy.filePath).toBe(join(accountAHome, 'projects', bucket, 'worker-fork-a.jsonl'))

    // 2. Checkpointed UI fork keeps writing to the currently selected account B.
    const uiCopy = await copyClaudeConversation(
      {
        identity: {
          sessionId: 'parent-worker-session',
          workspaceId: 'ws-1',
          hostId: 'local',
          agent: 'claude',
          providerHandle: claudeProviderHandle(parentProviderId, null)
        },
        checkpoint: {
          selectedItemId: 'claude:u1',
          settled: true,
          throughMessage: { sessionId: parentProviderId, uuid: 'u1' }
        },
        targetSessionId: 'ui-fork-session',
        providerSessionId: parentProviderId,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountAHome },
        title: 'UI fork'
      },
      {}
    )
    expect(materializeCalls[1]?.destinationDirectory).toBe(join(accountBHome, 'projects', bucket))
    expect(uiCopy.filePath).toBe(join(accountBHome, 'projects', bucket, 'ui-fork-b.jsonl'))

    // 3. Forked worker child launch stays pinned to managed account A even with account B selected.
    const childHandle = claudeProviderHandle('worker-fork-a', null)
    const managedChildRecord = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'child-worker-session' })),
      provider: 'claude',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountAHome },
      providerHandleChain: [
        {
          linkId: 'adopted-1',
          origin: 'adopted' as const,
          handle: childHandle,
          mintedAtFence: 1,
          observedAt: 1
        }
      ],
      forkedFrom: {
        sessionId: 'parent-worker-session',
        itemId: '',
        childBoundary: { kind: 'start' as const },
        plainName: true as const,
        pinnedAccountHome: true as const,
        pinnedAccountId: 'acct-a'
      }
    }
    const managedLaunch = await resolveClaudeLaunchPartFixture(managedChildRecord, {
      cwd: repo,
      providerHandle: childHandle
    })
    expect(managedLaunch.launch.account).toBe('managed')
    expect(managedLaunch.launch.accountRecipe).toEqual({
      route: 'managed',
      accountId: 'acct-a',
      home: accountAHome
    })
    expect(managedLaunch.launch.options.resume).toBe('worker-fork-a')

    // 4. Forked worker child from System account stays pinned to System even with managed B selected.
    const sysChildId = 'worker-fork-sys'
    writeFileSync(
      join(systemHome, 'projects', bucket, `${sysChildId}.jsonl`),
      '{"type":"user","uuid":"u1","parentUuid":null}\n'
    )
    const sysChildHandle = claudeProviderHandle(sysChildId, null)
    const systemChildRecord = {
      ...managedChildRecord,
      sessionId: 'child-worker-sys',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: systemHome },
      providerHandleChain: [
        {
          linkId: 'adopted-sys-1',
          origin: 'adopted' as const,
          handle: sysChildHandle,
          mintedAtFence: 1,
          observedAt: 1
        }
      ],
      forkedFrom: {
        sessionId: 'parent-worker-sys',
        itemId: '',
        childBoundary: { kind: 'start' as const },
        plainName: true as const,
        pinnedAccountHome: true as const,
        pinnedAccountId: null
      }
    }
    const systemLaunch = await resolveClaudeLaunchPartFixture(systemChildRecord, {
      cwd: repo,
      providerHandle: sysChildHandle
    })
    expect(systemLaunch.launch.account).toBe('system')
    expect(systemLaunch.launch.accountRecipe).toMatchObject({
      route: 'system',
      home: systemHome
    })
    expect(systemLaunch.launch.options.resume).toBe(sysChildId)

    // 5. System worker with unscoped Keychain login (configDir: null) keeps configDir: null even
    // when the desktop overlay injects newly selected managed account B's CLAUDE_CONFIG_DIR.
    const switchedDesktopOverlay = {
      [CLAUDE_PROFILE_POINTER_ENV]: router.pointerPath,
      CLAUDE_CONFIG_DIR: accountBHome,
      [CLAUDE_INJECTED_CONFIG_DIR_ENV]: accountBHome
    }
    const unscopedSystemRecord = {
      ...systemChildRecord,
      sessionId: 'child-worker-sys-unscoped',
      forkedFrom: {
        ...systemChildRecord.forkedFrom,
        pinnedConfigDir: null
      }
    }
    const unscopedLaunch = await resolveClaudeLaunchPartFixture(unscopedSystemRecord, {
      cwd: repo,
      providerHandle: sysChildHandle,
      launchEnv: switchedDesktopOverlay
    })
    expect(unscopedLaunch.launch.account).toBe('system')
    expect(unscopedLaunch.launch.accountRecipe).toEqual({
      route: 'system',
      home: systemHome,
      configDir: null
    })
    expect(unscopedLaunch.env.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(unscopedLaunch.inheritedEnvToDelete).toContain('CLAUDE_CONFIG_DIR')
    expect(
      claudeSpawnEnvForLaunch(
        unscopedLaunch.env,
        unscopedLaunch.launch.claudeConfigDir,
        unscopedLaunch.launch.accountRecipe
      ).CLAUDE_CONFIG_DIR
    ).toBeUndefined()

    // Even a legacy pinned System fork without pinnedConfigDir ignores B's injected overlay dir.
    const legacySystemLaunch = await resolveClaudeLaunchPartFixture(systemChildRecord, {
      cwd: repo,
      providerHandle: sysChildHandle,
      launchEnv: switchedDesktopOverlay
    })
    expect(legacySystemLaunch.launch.accountRecipe).toEqual({
      route: 'system',
      home: systemHome,
      configDir: null
    })
    expect(legacySystemLaunch.env.CLAUDE_CONFIG_DIR).toBeUndefined()

    // 6. System worker with an explicit custom CLAUDE_CONFIG_DIR retains that dir under B's overlay.
    const customDir = join(root, 'custom-claude-config')
    const customChildId = 'worker-fork-custom-sys'
    mkdirSync(join(customDir, 'projects', bucket), { recursive: true })
    writeFileSync(
      join(customDir, 'projects', bucket, `${customChildId}.jsonl`),
      '{"type":"user","uuid":"u1","parentUuid":null}\n'
    )
    const customHandle = claudeProviderHandle(customChildId, null)
    const customSystemRecord = {
      ...systemChildRecord,
      sessionId: 'child-worker-sys-custom',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: customDir },
      providerHandleChain: [
        {
          linkId: 'adopted-custom-1',
          origin: 'adopted' as const,
          handle: customHandle,
          mintedAtFence: 1,
          observedAt: 1
        }
      ],
      forkedFrom: {
        ...systemChildRecord.forkedFrom,
        pinnedConfigDir: customDir
      }
    }
    const customLaunch = await resolveClaudeLaunchPartFixture(customSystemRecord, {
      cwd: repo,
      providerHandle: customHandle,
      launchEnv: switchedDesktopOverlay
    })
    expect(customLaunch.launch.account).toBe('system')
    expect(customLaunch.launch.accountRecipe).toEqual({
      route: 'system',
      home: customDir,
      configDir: customDir
    })
    expect(customLaunch.env.CLAUDE_CONFIG_DIR).toBe(customDir)
    expect(
      claudeSpawnEnvForLaunch(
        customLaunch.env,
        customLaunch.launch.claudeConfigDir,
        customLaunch.launch.accountRecipe
      ).CLAUDE_CONFIG_DIR
    ).toBe(customDir)

    // 7. Managed account A fork stays on account A even when B's overlay is active.
    const managedUnderOverlay = await resolveClaudeLaunchPartFixture(managedChildRecord, {
      cwd: repo,
      providerHandle: childHandle,
      launchEnv: switchedDesktopOverlay
    })
    expect(managedUnderOverlay.launch.account).toBe('managed')
    expect(managedUnderOverlay.launch.accountRecipe).toEqual({
      route: 'managed',
      accountId: 'acct-a',
      home: accountAHome
    })
    expect(managedUnderOverlay.env.CLAUDE_CONFIG_DIR).toBe(accountAHome)
  } finally {
    materializeSpy.mockRestore()
  }
})
