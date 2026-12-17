import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import {
  prepareClaudeLaunchAccount,
  withClaudeLaunchAccountPin
} from '../../claude/structured/launch/claude-launch-account'
import { resolveClaudeStructuredLaunchHome } from '../../claude/structured/launch/claude-structured-launch-home'
import { ClaudeStructuredSessionAdapter } from '../../claude/structured/claude-structured-session-adapter'
import * as claudeProfileHomes from '../../claude-accounts/profiles/claude-profile-homes'
import * as codexClosings from '../../codex/app-server/codex-thread-closings'
import {
  chat,
  fakeCodex,
  launch as poolLaunch
} from '../../codex/app-server/shared-servers/codex-shared-server-pool-fixture'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import {
  codexRunAccount,
  prepareExplicitCodexLaunchAccountHome
} from '../../codex/structured/launch/codex-structured-launch-account'
import { codexStructuredLaunchPart } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import type { Store } from '../../persistence/loading-store/store'
import {
  createManagedAuth,
  createStore,
  testState
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { composeStructuredLaunch } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { ClaudeStreamJsonConnection } from '../../claude/claude-stream-json-connection'
import type { CodexAppServerConnection } from '../../codex/app-server/codex-app-server-connection-types'

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements.
  return store as unknown as Store
}

const envState = vi.hoisted(() => ({ userDataDir: '', fakeHomeDir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => envState.userDataDir } }))
vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, homedir: () => envState.fakeHomeDir || actual.homedir() }
})

const tempDirs: string[] = []
const mkRoot = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
const cAcct = (id: string, lastAuthenticatedAt = 1_000): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.com`,
  managedAuthPath: '',
  authMethod: 'subscription-oauth',
  createdAt: 1_000,
  updatedAt: lastAuthenticatedAt,
  lastAuthenticatedAt
})
const xAcct = (id: string, home: string, lastAuthenticatedAt = 1_000): CodexManagedAccount => ({
  id,
  email: `${id}@example.com`,
  managedHomePath: home,
  managedHomeRuntime: 'host',
  createdAt: 1_000,
  updatedAt: lastAuthenticatedAt,
  lastAuthenticatedAt
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('explicit Claude launch preparation without changing selection', () => {
  function setupRouter(onSetup?: (id: string) => Promise<void> | void) {
    const root = mkRoot('orca-explicit-claude-')
    const [dataRoot, userHome] = [join(root, 'data'), join(root, 'home')]
    mkdirSync(join(userHome, '.claude'), { recursive: true })
    let accounts = [cAcct('acct-a'), cAcct('acct-b'), cAcct('acct-c')]
    const router = new ClaudeProfileRouter({
      dataRoot,
      userHome,
      env: {},
      getSettings: () => ({
        claudeManagedAccounts: accounts,
        activeClaudeManagedAccountId: 'acct-b',
        activeClaudeManagedAccountIdsByRuntime: { host: 'acct-b', wsl: {} },
        agentStatusHooksEnabled: false,
        disabledTuiAgents: []
      }),
      runSetup: async ({ profile }) => {
        mkdirSync(profile.home, { recursive: true })
        await onSetup?.(profile.accountId)
        return { outcome: 'prepared' as const, surfaces: {}, warnings: [] }
      }
    })
    mkdirSync(router.accountHome('acct-b'), { recursive: true })
    router.publish()
    return { router, setAccounts: (next: ClaudeManagedAccount[]) => (accounts = next) }
  }

  it('prepares A and C concurrently while B stays selected, and distinguishes explicit null from undefined', async () => {
    const { router } = setupRouter()
    const [homeA, homeB, homeC] = ['acct-a', 'acct-b', 'acct-c'].map((id) => router.accountHome(id))
    const pointerBefore = readFileSync(router.pointerPath, 'utf8')
    expect(pointerBefore).toBe(homeB)

    const envA: Record<string, string> = { [CLAUDE_PROFILE_POINTER_ENV]: router.pointerPath }
    const envC: Record<string, string> = { [CLAUDE_PROFILE_POINTER_ENV]: router.pointerPath }
    const [recipeA, recipeC] = await Promise.all([
      prepareClaudeLaunchAccount(router, envA, '/record', false, 'acct-a'),
      prepareClaudeLaunchAccount(router, envC, '/record', false, 'acct-c')
    ])
    expect(recipeA).toEqual({ route: 'managed', accountId: 'acct-a', home: homeA })
    expect(recipeC).toEqual({ route: 'managed', accountId: 'acct-c', home: homeC })
    expect([envA.CLAUDE_CONFIG_DIR, envA[CLAUDE_INJECTED_CONFIG_DIR_ENV]]).toEqual([homeA, homeA])
    expect([envC.CLAUDE_CONFIG_DIR, envA[CLAUDE_PROFILE_POINTER_ENV]]).toEqual([homeC, undefined])
    expect(envC[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()
    expect(readFileSync(router.pointerPath, 'utf8')).toBe(pointerBefore)

    // Explicit null targets proven system default without coalescing to selected B.
    const envSys: Record<string, string> = { [CLAUDE_PROFILE_POINTER_ENV]: router.pointerPath }
    expect(await prepareClaudeLaunchAccount(router, envSys, '/record', false, null)).toEqual({
      route: 'system',
      home: router.systemDefaultHome(),
      configDir: null
    })
    expect([envSys.CLAUDE_CONFIG_DIR, envSys[CLAUDE_PROFILE_POINTER_ENV]]).toEqual([
      undefined,
      undefined
    ])
    expect(await withClaudeLaunchAccountPin(router, {}, '/record', false, null)).toEqual({})
    expect(await withClaudeLaunchAccountPin(router, {}, '/record', false, 'acct-c')).toEqual({
      CLAUDE_CONFIG_DIR: homeC
    })
    expect(await resolveClaudeStructuredLaunchHome(router, {}, '/record', 'acct-a')).toBe(homeA)
    expect(readFileSync(router.pointerPath, 'utf8')).toBe(pointerBefore)

    // Undefined preserves normal selection (OFF behavior).
    expect(await prepareClaudeLaunchAccount(router, {}, '/record')).toEqual({
      route: 'managed',
      accountId: 'acct-b',
      home: homeB
    })
  })

  it('fails closed on missing, replaced, unsupported, external-auth, and failed-close Claude launches', async () => {
    let replaceOnSetup = false
    const { router, setAccounts } = setupRouter((id) => {
      if (replaceOnSetup && id === 'acct-c') {
        setAccounts([cAcct('acct-a'), cAcct('acct-b'), cAcct('acct-c', 2_000)])
      }
    })
    await expect(
      prepareClaudeLaunchAccount(router, {}, '/record', false, 'missing-id')
    ).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
    replaceOnSetup = true
    await expect(
      prepareClaudeLaunchAccount(router, {}, '/record', false, 'acct-c')
    ).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
    replaceOnSetup = false

    for (const [env, target] of [
      [{ ANTHROPIC_API_KEY: 'sk-ext' }, 'acct-a'],
      [{ ANTHROPIC_BASE_URL: 'https://gateway.example.invalid' }, null]
    ] as const) {
      await expect(
        prepareClaudeLaunchAccount(router, { ...env }, '/record', false, target)
      ).rejects.toMatchObject({ reason: 'managedAccountEnvOverride' })
    }
    for (const target of ['acct-a', null] as const) {
      await expect(
        prepareClaudeLaunchAccount(undefined, {}, '/record', false, target)
      ).rejects.toMatchObject({ reason: 'launchPreparationFailed' })
    }

    // Failed close refuses before resolveLaunch runs for the explicit target.
    const homeB = router.accountHome('acct-b')
    const resolveLaunch = vi.fn(async ({ identity }: { identity: { sessionId: string } }) => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      cwd: '/tmp',
      env: {},
      envToDelete: [],
      claudeConfigDir: homeB,
      accountRecipe: { route: 'managed' as const, accountId: 'acct-b', home: homeB },
      providerSessionId: `p-${identity.sessionId}`,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'unknown' as const,
      continuesChain: false,
      options: {
        includePartialMessages: true,
        systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const },
        settingSources: [],
        supportedDialogKinds: [],
        extraArgs: {}
      }
    }))
    const adapter = new ClaudeStructuredSessionAdapter({
      resolveLaunch,
      openConnection: async (): Promise<ClaudeStreamJsonConnection> =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double stubs only the close/exit surface checked by failed-close refusal.
        ({
          pid: 4242,
          closed: false,
          spawned: Promise.resolve(),
          exited: new Promise(() => {}),
          initializationResult: async () => ({}),
          close: async () => false,
          exitVerdict: { root: 'live', tree: 'live' },
          send: async () => {}
        }) as unknown as ClaudeStreamJsonConnection,
      logger: { warn: vi.fn(), error: vi.fn() }
    })
    const baseIdentity = {
      sessionId: 's-close',
      workspaceId: 'w1',
      hostId: 'local',
      agent: 'claude' as const,
      providerHandle: null
    }
    await adapter.acquire({ identity: baseIdentity, fence: 1, spawnToken: 'tok-1' })
    resolveLaunch.mockClear()
    await expect(
      adapter.acquire({
        identity: baseIdentity,
        fence: 2,
        spawnToken: 'tok-2',
        targetAccountId: 'acct-c'
      })
    ).rejects.toThrow(/agent_session_acquisition_exit_unproven/)
    expect(resolveLaunch).not.toHaveBeenCalled()
    expect(claudeProfileHomes.isDirectory(homeB)).toBe(true)
  })
})

describe('explicit Codex launch preparation, thread move, pool separation, and cache isolation', () => {
  function setupCodexEnv(shareHistory = true) {
    const root = mkRoot('orca-explicit-codex-')
    const [userData, fakeHome] = [join(root, 'user-data'), join(root, 'home')]
    mkdirSync(userData, { recursive: true })
    mkdirSync(join(fakeHome, '.codex'), { recursive: true })
    envState.userDataDir = testState.userDataDir = userData
    envState.fakeHomeDir = testState.fakeHomeDir = fakeHome
    installFakeAppEnvironment({ getPath: () => envState.userDataDir })
    vi.stubEnv('ORCA_USER_DATA_PATH', userData)
    vi.stubEnv('HOME', fakeHome)
    vi.stubEnv('USERPROFILE', fakeHome)
    vi.stubEnv('CODEX_HOME', '')
    const [homeA, homeB, homeC] = ['acct-a', 'acct-b', 'acct-c'].map((id) =>
      createManagedAuth(userData, id, `{"id":"${id}"}`)
    )
    const store = createStore({
      ...getDefaultSettings(fakeHome),
      codexShareHistoryAcrossAccounts: shareHistory,
      codexManagedAccounts: [
        xAcct('acct-a', homeA),
        xAcct('acct-b', homeB),
        xAcct('acct-c', homeC)
      ],
      activeCodexManagedAccountId: 'acct-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acct-b', wsl: {} }
    })
    const service = new CodexRuntimeHomeService(asStore(store))
    store.updateSettings.mockClear()
    return { fakeHome, homeA, homeB, homeC, store, service }
  }

  it('prepares A and C concurrently while B stays selected, supports explicit null, and fails closed on invalid targets', async () => {
    const { fakeHome, homeA, homeB, homeC, store, service } = setupCodexEnv()
    const record = {
      provider: 'codex' as const,
      location: agentSessionRecordFixture().location
    }
    const prepareFn = ({
      launchEnv,
      targetAccountId
    }: {
      launchEnv: NodeJS.ProcessEnv
      targetAccountId?: string | null
    }) => service.prepareForCodexLaunchAsync(undefined, launchEnv, { targetAccountId })
    const prep = (targetAccountId: string | null, launchEnv: NodeJS.ProcessEnv = {}) =>
      prepareExplicitCodexLaunchAccountHome({
        record,
        launchDirectory: fakeHome,
        targetAccountId,
        store,
        launchEnv,
        prepareCodexLaunchHome: prepareFn
      })

    const [prepA, prepC] = await Promise.all([prep('acct-a'), prep('acct-c')])
    expect(prepA).toEqual({
      route: 'managed',
      accountId: 'acct-a',
      home: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, homeA)
    })
    expect(prepC).toEqual({
      route: 'managed',
      accountId: 'acct-c',
      home: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, homeC)
    })
    expect(store.getSettings().activeCodexManagedAccountId).toBe('acct-b')
    expect(store.updateSettings).not.toHaveBeenCalled()

    // Explicit null prepares proven system default; custom CODEX_HOME fails closed.
    expect(await prep(null)).toEqual({
      route: 'system',
      home: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, join(fakeHome, '.codex'))
    })
    await expect(prep(null, { CODEX_HOME: join(fakeHome, 'custom') })).rejects.toThrow(
      /custom CODEX_HOME/
    )

    // Missing and replaced mid-prep targets fail closed without clearing selection.
    await expect(prep('missing-id')).rejects.toMatchObject({ reason: 'launchPreparationFailed' })
    vi.spyOn(service, 'prepareAccountHistory').mockImplementationOnce(async () => {
      const cur = store.getSettings()
      cur.codexManagedAccounts = cur.codexManagedAccounts.map((a) =>
        a.id === 'acct-c' ? { ...a, lastAuthenticatedAt: 9_999 } : a
      )
    })
    await expect(prep('acct-c')).rejects.toThrow(/changed during preparation/)
    expect(store.getSettings().activeCodexManagedAccountId).toBe('acct-b')
    expect(store.updateSettings).not.toHaveBeenCalled()

    // Auxiliary non-Codex cache for selected B stays warm and uninvalidated across explicit Codex launches.
    let nonCodexPrepCalls = 0
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({ getSettings: () => store.getSettings() }),
      undefined,
      {
        prepareCodexStructuredLaunch: async (input) => {
          if (input.targetAccountId === undefined) {
            nonCodexPrepCalls += 1
          }
          return prepareFn(input)
        },
        resolveCodexStructuredLaunchHome: () => homeB
      }
    )
    expect(await runtime.prepareSelectedCodexHomeForChat()).toBe(homeB)
    expect(nonCodexPrepCalls).toBe(1)
    const explicit = await runtime.prepareStructuredAgentLaunchAccountHome(
      { ...agentSessionRecordFixture(), provider: 'codex', location: record.location },
      fakeHome,
      'acct-c'
    )
    expect(explicit).toMatchObject({ route: 'managed', accountId: 'acct-c' })
    expect(await runtime.prepareSelectedCodexHomeForChat()).toBe(homeB)
    expect(nonCodexPrepCalls).toBe(1)
  })

  it('moves Codex thread under unload/cancel checks, keeps pooled sibling alive, and publishes actual proof', async () => {
    const { fakeHome, homeA, homeB, homeC, store, service } = setupCodexEnv(false)
    const threadId = '01955555-5555-7555-8555-555555555555'
    const rolloutRel = join(
      'sessions',
      '2026',
      '12',
      '16',
      `rollout-2026-12-16T00-00-00-${threadId}.jsonl`
    )
    mkdirSync(join(homeB, 'sessions', '2026', '12', '16'), { recursive: true })
    writeFileSync(join(homeB, rolloutRel), '{"type":"session_meta"}\n', 'utf8')

    const record = {
      ...agentSessionRecordFixture(),
      provider: 'codex' as const,
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, homeA),
      launchedAccount: {
        route: 'managed' as const,
        accountId: 'acct-b',
        accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, homeB),
        fence: 1
      },
      providerHandleChain: [
        {
          linkId: 'l1',
          origin: 'created' as const,
          mintedAtFence: 1,
          observedAt: 1,
          handle: codexProviderHandle(threadId)
        }
      ]
    }
    const resolve = composeStructuredLaunch(
      CODEX_STRUCTURED_AGENT,
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable' as const, record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => fakeHome,
        resolveBaseEnvironment: async () => ({ PATH: process.env.PATH ?? '/usr/bin' }),
        resolveAgentEnvironment: async () => ({ PATH: process.env.PATH ?? '/usr/bin' })
      },
      codexStructuredLaunchPart({
        resolveCommand: () => ({ command: '/usr/local/bin/codex', prefixArgs: [] }),
        resolveLaunchArgs: () => [],
        savedSession: { hasProviderTurn: async () => true },
        prepareLaunchAccountHome: (rec, dir, targetAccountId) =>
          targetAccountId === undefined
            ? Promise.resolve({
                route: 'managed',
                accountId: 'acct-b',
                home: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, homeB)
              })
            : prepareExplicitCodexLaunchAccountHome({
                record: rec,
                launchDirectory: dir,
                targetAccountId,
                store,
                launchEnv: {},
                prepareCodexLaunchHome: ({ launchEnv, targetAccountId: id }) =>
                  service.prepareForCodexLaunchAsync(undefined, launchEnv, { targetAccountId: id })
              })
      })
    )
    const id = {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle(threadId)
    }

    // 1. Unproven unload refuses before moving rollout.
    const unloadSpy = vi
      .spyOn(codexClosings, 'waitForConfirmedCodexThreadUnload')
      .mockResolvedValueOnce(false)
    await expect(
      resolve({
        identity: id,
        spawnToken: 's1',
        targetAccountId: 'acct-c',
        start: { startedFor: 'm1', passive: false, current: () => true }
      })
    ).rejects.toThrow(/agent_kept_running_unreachable/)
    expect(existsSync(join(homeC, rolloutRel))).toBe(false)

    // 2. Cancellation before transfer aborts without moving rollout.
    let current = true
    unloadSpy.mockImplementationOnce(async () => ((current = false), true))
    await expect(
      resolve({
        identity: id,
        spawnToken: 's2',
        targetAccountId: 'acct-c',
        start: { startedFor: 'm1', passive: false, current: () => current }
      })
    ).rejects.toThrow(/superseded/)
    expect(existsSync(join(homeC, rolloutRel))).toBe(false)

    // 3. Confirmed unload moves rollout from launched home B to explicit C, preserving threadId.
    unloadSpy.mockResolvedValueOnce(true)
    const launchedC = await resolve({
      identity: id,
      spawnToken: 's3',
      targetAccountId: 'acct-c',
      start: { startedFor: 'm1', passive: false, current: () => true }
    })
    expect([launchedC.codexHome, launchedC.resumeThreadId]).toEqual([homeC, threadId])
    expect(launchedC.launchAccount).toEqual({
      route: 'managed',
      accountId: 'acct-c',
      codexHome: homeC
    })
    expect(existsSync(join(homeC, rolloutRel))).toBe(true)

    // 4. Pooled server separation: sibling on B stays alive; explicit A and C never join B's pool.
    const { pool, servers } = fakeCodex()
    const openOn = (sessionId: string, accountId: string, home: string) =>
      pool.open(poolLaunch(home), chat().handlers, {
        sessionId,
        skillRoots: [],
        codexVersion: 'codex-cli 0.167.0',
        launchAccount: { route: 'managed', accountId, codexHome: home }
      })
    const [sibB, runA, runC] = await Promise.all([
      openOn('sib-b', 'acct-b', homeB),
      openOn('chat-a', 'acct-a', homeA),
      openOn('chat-c', 'acct-c', homeC)
    ])
    expect([servers.length, sibB.closed]).toEqual([3, false])
    expect(codexRunAccount(launchedC, runC)).toEqual({
      kind: 'fresh',
      route: 'managed',
      accountId: 'acct-c',
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, homeC)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexRunAccount inspects only relay.reattached and relay.rebuilt.
    const keptRelay = { relayId: 'r1', reattached: true } as NonNullable<
      CodexAppServerConnection['relay']
    >
    expect(codexRunAccount(launchedC, { relay: keptRelay })).toEqual({ kind: 'kept' })
    await Promise.all([sibB.close(), runA.close(), runC.close()])
  })
})
