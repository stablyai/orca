import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionScopeKey } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV as INJECTED_DIR,
  CLAUDE_PROFILE_POINTER_ENV as POINTER_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import * as claudeProfileHomes from '../../claude-accounts/profiles/claude-profile-homes'
import { CLAUDE_STRUCTURED_AGENT } from '../../claude/structured/claude-structured-agent-definition'
import {
  assertKeptClaudeAgentMatchesTarget,
  prepareClaudeLaunchAccount,
  withClaudeLaunchAccountPin
} from '../../claude/structured/launch/claude-launch-account'
import { resolveClaudeStructuredLaunchHome } from '../../claude/structured/launch/claude-structured-launch-home'
import {
  CLAUDE_STRUCTURED_BASE_OPTIONS,
  claudeStructuredLaunchPart
} from '../../claude/structured/launch/claude-structured-launch-resolution'
import { ClaudeStructuredSessionAdapter } from '../../claude/structured/claude-structured-session-adapter'
import type { ClaudeStreamJsonConnection } from '../../claude/claude-stream-json-connection'
import * as codexClosings from '../../codex/app-server/codex-thread-closings'
import type { CodexAppServerConnection } from '../../codex/app-server/codex-app-server-connection-types'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import {
  codexRunAccount,
  prepareExplicitCodexLaunchAccountHome
} from '../../codex/structured/launch/codex-structured-launch-account'
import { codexStructuredLaunchPart } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import {
  createManagedAuth,
  createStore,
  testState
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { acquireOwner } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition'
import type { AttachFlowInput } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-flow'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { Store } from '../../persistence/loading-store/store'
import * as appProviderRelays from '../../provider-relay/app-provider-relays'
import { composeStructuredLaunch } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime-home service uses only getSettings/updateSettings.
const asStore = (store: ReturnType<typeof createStore>) => store as unknown as Store
const envState = vi.hoisted(() => ({ userDataDir: '', fakeHomeDir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => envState.userDataDir } }))
vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, homedir: () => envState.fakeHomeDir || actual.homedir() }
})

const FAIL = { reason: 'launchPreparationFailed' }
const tempDirs: string[] = []
const mkRoot = (p: string) => {
  const dir = mkdtempSync(join(tmpdir(), p))
  tempDirs.push(dir)
  return dir
}
const acct = (id: string, ts = 1_000) => ({
  id,
  email: `${id}@example.com`,
  createdAt: 1_000,
  updatedAt: ts,
  lastAuthenticatedAt: ts
})
const cAcct = (id: string, ts?: number): ClaudeManagedAccount => ({
  ...acct(id, ts),
  managedAuthPath: '',
  authMethod: 'subscription-oauth'
})
const xAcct = (id: string, home: string, ts?: number): CodexManagedAccount => ({
  ...acct(id, ts),
  managedHomePath: home,
  managedHomeRuntime: 'host'
})
const xHome = (p: string) => agentSessionAccountHome(CODEX_STRUCTURED_AGENT, p)
const jId = <A extends 'claude' | 'codex'>(
  sessionId: string,
  workspaceId: string,
  agent: A,
  providerHandle: ReturnType<typeof codexProviderHandle> | null = null
) => ({ sessionId, workspaceId, hostId: 'local', agent, providerHandle })
const sources = (record: ReturnType<typeof agentSessionRecordFixture>, cwd: string) => ({
  store: {
    selectWritableRecord: () => ({ kind: 'writable' as const, record }),
    requireWritableRecord: () => record,
    pinLaunchDirectory: async () => record
  },
  resolveWorkspacePath: async () => cwd,
  resolveBaseEnvironment: async () => ({ PATH: process.env.PATH ?? '/usr/bin' }),
  resolveAgentEnvironment: async () => ({ PATH: process.env.PATH ?? '/usr/bin' })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('explicit Claude launch preparation without changing selection', () => {
  function setupRouter(onSetup?: (id: string) => Promise<void> | void) {
    const root = mkRoot('orca-explicit-claude-')
    const [dataRoot, userHome] = [join(root, 'data'), join(root, 'home')]
    mkdirSync(join(userHome, '.claude'), { recursive: true })
    let accounts = ['acct-a', 'acct-b', 'acct-c'].map((id) => cAcct(id))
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
    const ptr = readFileSync(router.pointerPath, 'utf8')
    expect(ptr).toBe(homeB)
    const prep = (env: Record<string, string>, t?: string | null) =>
      prepareClaudeLaunchAccount(router, env, '/record', false, t)

    const envA: Record<string, string> = { [POINTER_ENV]: router.pointerPath }
    const envC: Record<string, string> = { [POINTER_ENV]: router.pointerPath }
    const [rA, rC] = await Promise.all([prep(envA, 'acct-a'), prep(envC, 'acct-c')])
    expect(rA).toEqual({ route: 'managed', accountId: 'acct-a', home: homeA })
    expect(rC).toEqual({ route: 'managed', accountId: 'acct-c', home: homeC })
    expect([envA.CLAUDE_CONFIG_DIR, envA[INJECTED_DIR], envA[POINTER_ENV]]).toEqual([
      homeA,
      homeA,
      undefined
    ])
    expect([envC.CLAUDE_CONFIG_DIR, envC[POINTER_ENV]]).toEqual([homeC, undefined])
    expect(readFileSync(router.pointerPath, 'utf8')).toBe(ptr)

    const envSys: Record<string, string> = { [POINTER_ENV]: router.pointerPath }
    expect(await prep(envSys, null)).toEqual({
      route: 'system',
      home: router.systemDefaultHome(),
      configDir: null
    })
    expect([envSys.CLAUDE_CONFIG_DIR, envSys[POINTER_ENV]]).toEqual([undefined, undefined])
    expect(await withClaudeLaunchAccountPin(router, {}, '/record', false, null)).toEqual({})
    expect(await withClaudeLaunchAccountPin(router, {}, '/record', false, 'acct-c')).toEqual({
      CLAUDE_CONFIG_DIR: homeC
    })
    expect(await resolveClaudeStructuredLaunchHome(router, {}, '/record', 'acct-a')).toBe(homeA)
    expect(readFileSync(router.pointerPath, 'utf8')).toBe(ptr)
    expect(await prep({})).toEqual({ route: 'managed', accountId: 'acct-b', home: homeB })
  })

  it('fails closed on missing, replaced, unsupported, external-auth, and failed-close Claude launches', async () => {
    let replaceOnSetup = false
    const { router, setAccounts } = setupRouter((id) => {
      if (replaceOnSetup && id === 'acct-c') {
        setAccounts([cAcct('acct-a'), cAcct('acct-b'), cAcct('acct-c', 2_000)])
      }
    })
    const prep = (
      r: ClaudeProfileRouter | undefined,
      env: Record<string, string>,
      t: string | null
    ) => prepareClaudeLaunchAccount(r, env, '/record', false, t)
    const missing = { reason: 'claudeAccountFolderMissing' }
    await expect(prep(router, {}, 'missing-id')).rejects.toMatchObject(missing)
    replaceOnSetup = true
    await expect(prep(router, {}, 'acct-c')).rejects.toMatchObject(missing)
    replaceOnSetup = false

    const ext = { reason: 'managedAccountEnvOverride' }
    await expect(prep(router, { ANTHROPIC_API_KEY: 'sk-ext' }, 'acct-a')).rejects.toMatchObject(ext)
    await expect(
      prep(router, { ANTHROPIC_BASE_URL: 'https://gw.invalid' }, null)
    ).rejects.toMatchObject(ext)
    await expect(prep(undefined, {}, 'acct-a')).rejects.toMatchObject(FAIL)
    await expect(prep(undefined, {}, null)).rejects.toMatchObject(FAIL)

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
      options: CLAUDE_STRUCTURED_BASE_OPTIONS
    }))
    const fakeConn = {
      pid: 4242,
      closed: false,
      spawned: Promise.resolve(),
      exited: new Promise(() => {}),
      initializationResult: async () => ({}),
      close: async () => false,
      exitVerdict: { root: 'live', tree: 'live' },
      send: async () => {}
    }
    const adapter = new ClaudeStructuredSessionAdapter({
      resolveLaunch,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only the close/exit surface checked by failed-close refusal.
      openConnection: async () => fakeConn as unknown as ClaudeStreamJsonConnection,
      logger: { warn: vi.fn(), error: vi.fn() }
    })
    const identity = jId('s-close', 'w1', 'claude')
    await adapter.acquire({ identity, fence: 1, spawnToken: 'tok-1' })
    expect(resolveLaunch.mock.calls[0]?.[0]).not.toHaveProperty('start')
    resolveLaunch.mockClear()
    await expect(
      adapter.acquire({ identity, fence: 2, spawnToken: 'tok-2', targetAccountId: 'acct-c' })
    ).rejects.toThrow(/agent_session_acquisition_exit_unproven/)
    expect(resolveLaunch).not.toHaveBeenCalled()
    expect(claudeProfileHomes.isDirectory(homeB)).toBe(true)
  })
})

describe('explicit Codex launch preparation, thread move, and fail-closed guards', () => {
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
    const record = { provider: 'codex' as const, location: agentSessionRecordFixture().location }
    const prepareFn = (a: { launchEnv: NodeJS.ProcessEnv; targetAccountId?: string | null }) =>
      service.prepareForCodexLaunchAsync(undefined, a.launchEnv, {
        targetAccountId: a.targetAccountId
      })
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
    expect(prepA).toEqual({ route: 'managed', accountId: 'acct-a', home: xHome(homeA) })
    expect(prepC).toEqual({ route: 'managed', accountId: 'acct-c', home: xHome(homeC) })
    expect(store.getSettings().activeCodexManagedAccountId).toBe('acct-b')
    expect(store.updateSettings).not.toHaveBeenCalled()

    expect(await prep(null)).toEqual({ route: 'system', home: xHome(join(fakeHome, '.codex')) })
    await expect(prep(null, { CODEX_HOME: join(fakeHome, 'custom') })).rejects.toThrow(
      /custom CODEX_HOME/
    )
    await expect(prep('missing-id')).rejects.toMatchObject(FAIL)
    vi.spyOn(service, 'prepareAccountHistory').mockImplementationOnce(async () => {
      const cur = store.getSettings()
      cur.codexManagedAccounts = cur.codexManagedAccounts.map((a) =>
        a.id === 'acct-c' ? { ...a, lastAuthenticatedAt: 9_999 } : a
      )
    })
    await expect(prep('acct-c')).rejects.toThrow(/changed during preparation/)
    expect(store.getSettings().activeCodexManagedAccountId).toBe('acct-b')
    expect(store.updateSettings).not.toHaveBeenCalled()

    let nonCodexPrepCalls = 0
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({ getSettings: () => store.getSettings() }),
      undefined,
      {
        prepareCodexStructuredLaunch: async (i) => {
          nonCodexPrepCalls += Number(i.targetAccountId === undefined)
          return prepareFn(i)
        },
        resolveCodexStructuredLaunchHome: () => homeB
      }
    )
    expect(await runtime.prepareSelectedCodexHomeForChat()).toBe(homeB)
    const explicit = await runtime.prepareStructuredAgentLaunchAccountHome(
      { ...agentSessionRecordFixture(), provider: 'codex', location: record.location },
      fakeHome,
      'acct-c'
    )
    expect(explicit).toMatchObject({ route: 'managed', accountId: 'acct-c' })
    expect(await runtime.prepareSelectedCodexHomeForChat()).toBe(homeB)
    expect(nonCodexPrepCalls).toBe(1)
  })

  it('moves Codex thread under unload/cancel checks, keeps default sourceHome, refuses passive rebind, and publishes proof', async () => {
    const { fakeHome, homeA, homeB, homeC, store, service } = setupCodexEnv(false)
    const threadId = '01955555-5555-7555-8555-555555555555'
    const rolloutDir = join('sessions', '2026', '12', '16')
    const rolloutRel = join(rolloutDir, `rollout-2026-12-16T00-00-00-${threadId}.jsonl`)
    mkdirSync(join(homeB, rolloutDir), { recursive: true })
    writeFileSync(join(homeB, rolloutRel), '{"type":"session_meta"}\n', 'utf8')

    const handle = codexProviderHandle(threadId)
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'codex' as const,
      accountHome: xHome(homeA),
      launchedAccount: {
        route: 'managed' as const,
        accountId: 'acct-b',
        accountHome: xHome(homeB),
        fence: 1
      },
      providerHandleChain: [
        { linkId: 'l1', origin: 'created' as const, mintedAtFence: 1, observedAt: 1, handle }
      ]
    }
    const resolve = composeStructuredLaunch(
      CODEX_STRUCTURED_AGENT,
      sources(record, fakeHome),
      codexStructuredLaunchPart({
        resolveCommand: () => ({ command: '/usr/local/bin/codex', prefixArgs: [] }),
        resolveLaunchArgs: () => [],
        savedSession: { hasProviderTurn: async () => true },
        prepareLaunchAccountHome: (rec, dir, targetAccountId) =>
          targetAccountId === undefined
            ? Promise.resolve({ route: 'managed', accountId: 'acct-a', home: xHome(homeA) })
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
    const identity = jId(record.sessionId, record.location.workspaceId, 'codex', handle)
    const run = (tok: string, targetAccountId?: string, passive = false, current = () => true) =>
      resolve({
        identity,
        spawnToken: tok,
        ...(targetAccountId !== undefined ? { targetAccountId } : {}),
        start: { startedFor: 'm1', passive, current }
      })

    const unloadSpy = vi.spyOn(codexClosings, 'waitForConfirmedCodexThreadUnload')
    expect((await run('s0')).codexHome).toBe(homeA)
    expect(unloadSpy).not.toHaveBeenCalled()
    await expect(run('sp', 'acct-c', true)).rejects.toMatchObject(FAIL)

    unloadSpy.mockResolvedValueOnce(false)
    await expect(run('s1', 'acct-c')).rejects.toThrow(/agent_kept_running_unreachable/)
    expect(existsSync(join(homeC, rolloutRel))).toBe(false)

    let current = true
    unloadSpy.mockImplementationOnce(async () => ((current = false), true))
    await expect(run('s2', 'acct-c', false, () => current)).rejects.toThrow(/superseded/)
    expect(existsSync(join(homeC, rolloutRel))).toBe(false)

    unloadSpy.mockResolvedValueOnce(true)
    const launchedC = await run('s3', 'acct-c')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexRunAccount inspects only relay.reattached and relay.rebuilt.
    const keptRelay = { relayId: 'r1', reattached: true } as NonNullable<
      CodexAppServerConnection['relay']
    >
    expect([
      launchedC.codexHome,
      launchedC.resumeThreadId,
      launchedC.launchAccount,
      existsSync(join(homeC, rolloutRel)),
      codexRunAccount(launchedC),
      codexRunAccount(launchedC, { relay: keptRelay })
    ]).toEqual([
      homeC,
      threadId,
      { route: 'managed', accountId: 'acct-c', codexHome: homeC },
      true,
      { kind: 'fresh', route: 'managed', accountId: 'acct-c', accountHome: xHome(homeC) },
      { kind: 'kept' }
    ])
  })

  it('preserves omitted-target Claude cancellation and fails closed on unsupported providers, kept relays, and retained owners', async () => {
    const claudeHome = join(mkRoot('orca-claude-f2-'), '.claude')
    const baseRec = agentSessionRecordFixture()
    const keptToken = baseRec.lease.ownerProcess?.spawnToken ?? 'tok-kept'
    const claudeRec = {
      ...baseRec,
      provider: 'claude' as const,
      providerHandleChain: [],
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: claudeHome },
      acquiredAccount: {
        version: 1 as const,
        hostId: 'local',
        sessionId: baseRec.sessionId,
        scope: agentSessionScopeKey(baseRec.location),
        context: null,
        fence: baseRec.lease.runtimeFence,
        observedThroughFence: baseRec.lease.runtimeFence,
        generation: 'g1',
        spawnToken: keptToken,
        recipe: { route: 'managed' as const, accountId: 'acct-b', home: claudeHome }
      }
    }
    const resolveClaude = composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      sources(claudeRec, claudeHome),
      claudeStructuredLaunchPart({
        resolveLaunchArgs: () => [],
        resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
        resolveAuthPolicy: () => ({ account: 'system', env: {} })
      })
    )
    const runClaude = (targetAccountId?: string | null) =>
      resolveClaude({
        identity: jId(claudeRec.sessionId, claudeRec.location.workspaceId, 'claude'),
        spawnToken: 'tok-c',
        start: { startedFor: 'm1', passive: false, current: () => false },
        ...(targetAccountId !== undefined ? { targetAccountId } : {})
      })
    await expect(runClaude()).resolves.toMatchObject({ claudeConfigDir: claudeHome })

    vi.spyOn(appProviderRelays, 'keptRunningProviderRelayPid').mockReturnValue(4242)
    vi.spyOn(appProviderRelays, 'keptProviderRelaySpawnToken').mockReturnValue(keptToken)
    await expect(runClaude('acct-a')).rejects.toMatchObject(FAIL)
    await expect(runClaude(null)).rejects.toMatchObject(FAIL)
    expect(() => assertKeptClaudeAgentMatchesTarget(claudeRec, 'acct-b')).not.toThrow()

    const acpAcquire = vi.fn()
    await expect(
      acquireOwner(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checks pre-mint refusal before other AttachFlowInput fields are read.
        {
          adapter: { acquire: acpAcquire, close: vi.fn() },
          params: hostTestAttachParams(null),
          targetAccountId: 'acct-a'
        } as unknown as AttachFlowInput,
        {
          ...baseRec,
          provider: 'acp' as const,
          lease: { ...baseRec.lease, reservedSpawnToken: 'tok-acp' }
        }
      )
    ).rejects.toMatchObject(FAIL)
    expect(acpAcquire).not.toHaveBeenCalled()

    const createParams = hostTestAttachParams(null, {
      envelope: {
        ...hostTestAttachParams(null).envelope,
        clientOperationId: `1800000000000-${'a'.repeat(32)}`
      }
    })
    const rig = await createQueuedMessageTestRig({
      attach: createParams,
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => ({
          ...(await adapter.acquire(input)),
          launchAccount: {
            kind: 'fresh' as const,
            route: 'managed' as const,
            accountId: 'acct-b',
            accountHome: xHome('/profiles/b')
          }
        })
      })
    })
    try {
      const { host } = rig
      const { sessions, lifetime } = host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(HOST_TEST_SESSION)?.child?.phase).toBe('ready'))
      const attach = (targetAccountId: string | null) =>
        host.attach(QUEUED_RIG_CALLER, createParams, { targetAccountId })
      const refused = { ok: false, refusal: { details: FAIL } }
      expect(await attach('acct-a')).toMatchObject(refused)
      expect(await attach(null)).toMatchObject(refused)
      expect(await attach('acct-b')).toMatchObject({ ok: true })
      await host.serialize(HOST_TEST_SESSION, () =>
        lifetime.stopAgent(HOST_TEST_SESSION, { cause: 'evict', resting: true })
      )
      expect(await attach('acct-a')).toMatchObject(refused)
      expect(await attach('acct-b')).toMatchObject({ ok: true })
    } finally {
      await rig.dispose()
    }
  })
})
