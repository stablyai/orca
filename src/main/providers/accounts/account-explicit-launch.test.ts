import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ClaudeAccountRecipe } from '../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { agentSessionScopeKey } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import * as routing from '../../../shared/agent-accounts/claude/claude-profile-routing'
import type * as Accts from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { isDirectory } from '../../claude-accounts/profiles/claude-profile-homes'
import { assertKeptClaudeAgentMatchesTarget } from '../../claude/relay/claude-kept-agent-account'
import { CLAUDE_STRUCTURED_AGENT } from '../../claude/structured/claude-structured-agent-definition'
import * as claudeLaunch from '../../claude/structured/launch/claude-launch-account'
import { resolveClaudeStructuredLaunchHome } from '../../claude/structured/launch/claude-structured-launch-home'
import * as claudeRes from '../../claude/structured/launch/claude-structured-launch-resolution'
import { ClaudeStructuredSessionAdapter } from '../../claude/structured/claude-structured-session-adapter'
import type { ClaudeStreamJsonConnection } from '../../claude/claude-stream-json-connection'
import * as codexClosings from '../../codex/app-server/codex-thread-closings'
import type { CodexAppServerConnection } from '../../codex/app-server/codex-app-server-connection-types'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import * as codexLaunch from '../../codex/structured/launch/codex-structured-launch-account'
import { codexStructuredLaunchPart } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import * as harness from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { acquireOwner } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition'
import { assertExplicitAttachTargetProven } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-context'
import type { AttachFlowInput } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-flow'
import * as hostData from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import * as qRig from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { Store } from '../../persistence/loading-store/store'
import * as relays from '../../provider-relay/app-provider-relays'
import { composeStructuredLaunch } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime-home service uses only getSettings/updateSettings.
const asStore = (s: ReturnType<typeof harness.createStore>) => s as unknown as Store
const envState = vi.hoisted(() => ({ userDataDir: '', fakeHomeDir: '' }))
vi.mock('node:fs/promises', { spy: true })
vi.mock('electron', () => ({ app: { getPath: () => envState.userDataDir } }))
vi.mock(import('node:os'), async (orig) => {
  const a = await orig()
  return { ...a, homedir: () => envState.fakeHomeDir || a.homedir() }
})

const INJ = routing.CLAUDE_INJECTED_CONFIG_DIR_ENV
const PTR = routing.CLAUDE_PROFILE_POINTER_ENV
const FAIL = { reason: 'launchPreparationFailed' }
const dirs: string[] = []
const mkRoot = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
const ts = (t = 1_000) => ({ createdAt: 1_000, updatedAt: t, lastAuthenticatedAt: t })
const cAcct = (id: string, t?: number): Accts.ClaudeManagedAccount => ({
  id,
  email: `${id}@example.com`,
  ...ts(t),
  managedAuthPath: '',
  authMethod: 'subscription-oauth'
})
const xAcct = (id: string, managedHomePath: string): Accts.CodexManagedAccount => ({
  id,
  email: `${id}@example.com`,
  ...ts(),
  managedHomePath,
  managedHomeRuntime: 'host'
})
const mC = (accountId: string, home: string) => ({ route: 'managed' as const, accountId, home })
const mX = (accountId: string, p: string) => ({ ...mC(accountId, ''), home: xHome(p) })
const xHome = (p: string) => agentSessionAccountHome(CODEX_STRUCTURED_AGENT, p)
const coverA = (h: string) =>
  writeFileSync(join(h, '.claude.json'), '{"oauthAccount":{"emailAddress":"acct-a@example.com"}}')
const jId = <A extends 'claude' | 'codex'>(
  sessionId: string,
  workspaceId: string,
  agent: A,
  providerHandle: ReturnType<typeof codexProviderHandle> | null = null
) => ({ sessionId, workspaceId, hostId: 'local', agent, providerHandle })
const sources = (record: ReturnType<typeof agentSessionRecordFixture>, cwd: string) => {
  const env = { PATH: process.env.PATH ?? '/usr/bin' }
  return {
    store: {
      selectWritableRecord: () => ({ kind: 'writable' as const, record }),
      requireWritableRecord: () => record,
      pinLaunchDirectory: async () => record
    },
    resolveWorkspacePath: async () => cwd,
    resolveBaseEnvironment: async () => env,
    resolveAgentEnvironment: async () => env
  }
}
const claudeRecWith = (recipe: ClaudeAccountRecipe, accountId?: string) => {
  const base = agentSessionRecordFixture()
  const tok = base.lease.ownerProcess?.spawnToken ?? 'tok-kept'
  const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: recipe.home }
  const f = base.lease.runtimeFence
  const a1 = { version: 1 as const, hostId: 'local', context: null, generation: 'g1', recipe }
  const a2 = { sessionId: base.sessionId, scope: agentSessionScopeKey(base.location), fence: f }
  const acquiredAccount = { ...a1, ...a2, observedThroughFence: f, spawnToken: tok }
  const launched = accountId
    ? { launchedAccount: { route: 'managed' as const, accountId, accountHome: home, fence: f } }
    : {}
  const r1 = { ...base, provider: 'claude' as const, providerHandleChain: [], accountHome: home }
  return { base, tok, rec: { ...r1, ...launched, acquiredAccount } }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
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
    const prepRaw = (env: Record<string, string>, t?: string | null, r?: ClaudeProfileRouter) =>
      claudeLaunch.prepareClaudeLaunchAccount(r, env, '/record', false, t)
    const prep = (env: Record<string, string>, t?: string | null) => prepRaw(env, t, router)
    const bumpC = (t: number) => (accounts = [cAcct('acct-a'), cAcct('acct-b'), cAcct('acct-c', t)])
    return { router, userHome, prep, prepRaw, bumpC }
  }

  it('prepares A and C concurrently while B stays selected, supports covered-by-system-default, and distinguishes null from undefined', async () => {
    const { router, userHome, prep } = setupRouter()
    const [homeA, homeB, homeC] = ['acct-a', 'acct-b', 'acct-c'].map((id) => router.accountHome(id))
    const ptr = readFileSync(router.pointerPath, 'utf8')
    expect(ptr).toBe(homeB)
    const [envA, envC]: Record<string, string>[] = [
      { [PTR]: router.pointerPath },
      { [PTR]: router.pointerPath }
    ]
    expect(await Promise.all([prep(envA, 'acct-a'), prep(envC, 'acct-c')])).toEqual([
      mC('acct-a', homeA),
      mC('acct-c', homeC)
    ])
    const pick = (e: Record<string, string>) => [e.CLAUDE_CONFIG_DIR, e[INJ], e[PTR]]
    expect([pick(envA), pick(envC)]).toEqual([
      [homeA, homeA, undefined],
      [homeC, homeC, undefined]
    ])
    const envSys: Record<string, string> = { [PTR]: router.pointerPath }
    const sysHome = router.systemDefaultHome()
    const pin = (t: string | null) =>
      claudeLaunch.withClaudeLaunchAccountPin(router, {}, '/record', false, t)
    expect(await prep(envSys, null)).toEqual({ route: 'system', home: sysHome, configDir: null })
    expect(pick(envSys)).toEqual([undefined, undefined, undefined])
    expect(await prep({ CLAUDE_CONFIG_DIR: `${sysHome}/` }, null)).toMatchObject({
      route: 'system'
    })
    expect([await pin(null), await pin('acct-c')]).toEqual([{}, { CLAUDE_CONFIG_DIR: homeC }])
    expect(await resolveClaudeStructuredLaunchHome(router, {}, '/record', 'acct-a')).toBe(homeA)
    expect(await prep({})).toEqual(mC('acct-b', homeB))

    coverA(userHome)
    const envCov: Record<string, string> = {}
    const cov = await prep(envCov, 'acct-a')
    expect([cov, envCov.CLAUDE_CONFIG_DIR]).toEqual([mC('acct-a', sysHome), undefined])
    const { rec: covRec, tok } = claudeRecWith(cov, 'acct-a')
    vi.spyOn(relays, 'keptRunningProviderRelayPid').mockReturnValue(4242)
    vi.spyOn(relays, 'keptProviderRelaySpawnToken').mockReturnValue(tok)
    expect(() => assertKeptClaudeAgentMatchesTarget(covRec, 'acct-a')).not.toThrow()
    expect(() => assertExplicitAttachTargetProven('acct-a', covRec)).not.toThrow()
    expect(() => assertKeptClaudeAgentMatchesTarget(covRec, null)).toThrow()
    expect(readFileSync(router.pointerPath, 'utf8')).toBe(ptr)
  })

  it('fails closed on missing, replaced, lstat-TOCTOU, config-dir-override, external-auth, unsupported, and failed-close Claude launches', async () => {
    let replaceOnSetup = false
    const { router, userHome, prep, prepRaw, bumpC } = setupRouter((id) => {
      if (replaceOnSetup && id === 'acct-c') {
        bumpC(2_000)
      }
    })
    const missing = { reason: 'claudeAccountFolderMissing' }
    await expect(prep({}, 'missing-id')).rejects.toMatchObject(missing)
    replaceOnSetup = true
    await expect(prep({}, 'acct-c')).rejects.toMatchObject(missing)
    replaceOnSetup = false
    const realLstat = fsPromises.lstat
    vi.spyOn(fsPromises, 'lstat').mockImplementationOnce(async (...args) => {
      const stats = await realLstat(...args)
      bumpC(3_000)
      return stats
    })
    await expect(prep({}, 'acct-c')).rejects.toMatchObject(missing)

    const ext = { reason: 'managedAccountEnvOverride' }
    const otherDir = join(userHome, 'other-claude')
    await expect(prep({ CLAUDE_CONFIG_DIR: otherDir }, null)).rejects.toMatchObject(ext)
    coverA(userHome)
    for (const [env, t] of [
      [{ CLAUDE_CONFIG_DIR: otherDir }, 'acct-a'],
      [{ ANTHROPIC_API_KEY: 'sk-ext' }, 'acct-a'],
      [{ ANTHROPIC_BASE_URL: 'https://gw.invalid' }, null]
    ] as const) {
      await expect(prep(env, t)).rejects.toMatchObject(ext)
    }
    await expect(prepRaw({}, 'acct-a')).rejects.toMatchObject(FAIL)
    await expect(prepRaw({}, null)).rejects.toMatchObject(FAIL)

    const homeB = router.accountHome('acct-b')
    const b1 = { pathToClaudeCodeExecutable: '/usr/local/bin/claude', cwd: '/tmp', env: {} }
    const b2 = { envToDelete: [], claudeConfigDir: homeB, accountRecipe: mC('acct-b', homeB) }
    const b3 = { resumeLeafUuid: null, resumesTranscript: false, continuesChain: false }
    const baseLaunch = {
      ...b1,
      ...b2,
      ...b3,
      cliFlag: async () => 'unknown' as const,
      options: claudeRes.CLAUDE_STRUCTURED_BASE_OPTIONS
    }
    const resolveLaunch = vi.fn(async ({ identity }: { identity: { sessionId: string } }) => ({
      ...baseLaunch,
      providerSessionId: `p-${identity.sessionId}`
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only close/exit surface.
      openConnection: async () => fakeConn as unknown as ClaudeStreamJsonConnection,
      logger: { warn: vi.fn(), error: vi.fn() }
    })
    const id = jId('s-close', 'w1', 'claude')
    await adapter.acquire({ identity: id, fence: 1, spawnToken: 'tok-1' })
    expect(resolveLaunch.mock.calls[0]?.[0]).not.toHaveProperty('start')
    resolveLaunch.mockClear()
    await expect(
      adapter.acquire({ identity: id, fence: 2, spawnToken: 'tok-2', targetAccountId: 'acct-c' })
    ).rejects.toThrow(/agent_session_acquisition_exit_unproven/)
    expect([resolveLaunch.mock.calls.length, isDirectory(homeB)]).toEqual([0, true])
  })
})

describe('explicit Codex launch preparation, thread move, and fail-closed guards', () => {
  function setupCodexEnv(shareHistory = true) {
    const root = mkRoot('orca-explicit-codex-')
    const [uData, home] = [join(root, 'user-data'), join(root, 'home')]
    ;[uData, join(home, '.codex')].forEach((d) => mkdirSync(d, { recursive: true }))
    envState.userDataDir = harness.testState.userDataDir = uData
    envState.fakeHomeDir = harness.testState.fakeHomeDir = home
    installFakeAppEnvironment({ getPath: () => envState.userDataDir })
    for (const [k, v] of [
      ['ORCA_USER_DATA_PATH', uData],
      ['HOME', home],
      ['USERPROFILE', home],
      ['CODEX_HOME', '']
    ]) {
      vi.stubEnv(k, v)
    }
    const [homeA, homeB, homeC] = ['acct-a', 'acct-b', 'acct-c'].map((id) =>
      harness.createManagedAuth(uData, id, `{"id":"${id}"}`)
    )
    const store = harness.createStore({
      ...getDefaultSettings(home),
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
    const record = { provider: 'codex', location: agentSessionRecordFixture().location }
    const prepFn = (a: { launchEnv: NodeJS.ProcessEnv; targetAccountId?: string | null }) =>
      service.prepareForCodexLaunchAsync(undefined, a.launchEnv, {
        targetAccountId: a.targetAccountId
      })
    const prep = (t: string | null, launchEnv: NodeJS.ProcessEnv = {}, rec = record, dir = home) =>
      codexLaunch.prepareExplicitCodexLaunchAccountHome({
        record: rec,
        launchDirectory: dir,
        targetAccountId: t,
        store,
        launchEnv,
        prepareCodexLaunchHome: prepFn
      })
    return { home, homeA, homeB, homeC, store, service, record, prepFn, prep }
  }

  it('prepares A and C concurrently while B stays selected, imports mirror login on null, retries history-mode flips, and fails closed', async () => {
    const { home, homeA, homeB, homeC, store, service, record, prepFn, prep } = setupCodexEnv()
    expect(await Promise.all([prep('acct-a'), prep('acct-c')])).toEqual([
      mX('acct-a', homeA),
      mX('acct-c', homeC)
    ])
    const proto = Object.getPrototypeOf(service)
    const copySpy = vi.spyOn(proto, 'copyMirrorLoginIntoEmptySystemHome')
    const recSpy = vi.spyOn(proto, 'reconcileLegacySharedHomeForRetainedPanes')
    expect(service.prepareForCodexLaunch(undefined, {}, { targetAccountId: null })).toBeNull()
    expect(await prep(null)).toEqual({ route: 'system', home: xHome(join(home, '.codex')) })
    expect([copySpy.mock.calls.length, recSpy.mock.calls.length]).toEqual([2, 2])
    await expect(prep(null, { CODEX_HOME: join(home, 'custom') })).rejects.toThrow(/CODEX_HOME/)
    await expect(prep('missing-id')).rejects.toMatchObject(FAIL)

    const histSpy = vi.spyOn(service, 'prepareAccountHistory')
    histSpy
      .mockImplementationOnce(async () => {
        store.getSettings().codexShareHistoryAcrossAccounts = false
      })
      .mockResolvedValueOnce(undefined)
    expect(await prep('acct-a')).toEqual(mX('acct-a', homeA))
    expect(histSpy).toHaveBeenCalledTimes(2)
    histSpy.mockClear().mockImplementation(async () => {
      const s = store.getSettings()
      s.codexShareHistoryAcrossAccounts = !s.codexShareHistoryAcrossAccounts
    })
    await expect(prep('acct-a')).rejects.toThrow(/history sharing mode changed/)
    expect(histSpy).toHaveBeenCalledTimes(3)
    histSpy.mockReset().mockImplementationOnce(async () => {
      const cur = store.getSettings()
      cur.codexManagedAccounts = cur.codexManagedAccounts.map((a) =>
        a.id === 'acct-c' ? { ...a, lastAuthenticatedAt: 9_999 } : a
      )
    })
    await expect(prep('acct-c')).rejects.toThrow(/changed during preparation/)
    expect(store.getSettings().activeCodexManagedAccountId).toBe('acct-b')
    expect(store.updateSettings).not.toHaveBeenCalled()

    let nonCodex = 0
    const rt = new OrcaRuntimeService(
      partialRuntimeStore({ getSettings: () => store.getSettings() }),
      undefined,
      {
        prepareCodexStructuredLaunch: async (i) => {
          nonCodex += Number(i.targetAccountId === undefined)
          return prepFn(i)
        },
        resolveCodexStructuredLaunchHome: () => homeB
      }
    )
    expect(await rt.prepareSelectedCodexHomeForChat()).toBe(homeB)
    const rec = {
      ...agentSessionRecordFixture(),
      provider: 'codex' as const,
      location: record.location
    }
    expect(await rt.prepareStructuredAgentLaunchAccountHome(rec, home, 'acct-c')).toMatchObject({
      route: 'managed',
      accountId: 'acct-c'
    })
    expect([await rt.prepareSelectedCodexHomeForChat(), nonCodex]).toEqual([homeB, 1])
  })

  it('moves Codex thread under unload/cancel checks, keeps default sourceHome, refuses passive rebind, and publishes proof', async () => {
    const { home, homeA, homeB, homeC, prep } = setupCodexEnv(false)
    const tid = '01955555-5555-7555-8555-555555555555'
    const dir = join('sessions', '2026', '12', '16')
    const rel = join(dir, `rollout-2026-12-16T00-00-00-${tid}.jsonl`)
    mkdirSync(join(homeB, dir), { recursive: true })
    writeFileSync(join(homeB, rel), '{"type":"session_meta"}\n', 'utf8')
    const handle = codexProviderHandle(tid)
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
      sources(record, home),
      codexStructuredLaunchPart({
        resolveCommand: () => ({ command: '/usr/local/bin/codex', prefixArgs: [] }),
        resolveLaunchArgs: () => [],
        savedSession: { hasProviderTurn: async () => true },
        prepareLaunchAccountHome: (rec, d, t) =>
          t === undefined ? Promise.resolve(mX('acct-a', homeA)) : prep(t, {}, rec, d)
      })
    )
    const id = jId(record.sessionId, record.location.workspaceId, 'codex', handle)
    const run = (tok: string, t?: string, passive = false, current = () => true) =>
      resolve({
        identity: id,
        spawnToken: tok,
        ...(t !== undefined ? { targetAccountId: t } : {}),
        start: { startedFor: 'm1', passive, current }
      })

    const unloadSpy = vi.spyOn(codexClosings, 'waitForConfirmedCodexThreadUnload')
    expect((await run('s0')).codexHome).toBe(homeA)
    expect(unloadSpy).not.toHaveBeenCalled()
    await expect(run('sp', 'acct-c', true)).rejects.toMatchObject(FAIL)
    unloadSpy.mockResolvedValueOnce(false)
    await expect(run('s1', 'acct-c')).rejects.toThrow(/agent_kept_running_unreachable/)
    expect(existsSync(join(homeC, rel))).toBe(false)
    let cur = true
    unloadSpy.mockImplementationOnce(async () => ((cur = false), true))
    await expect(run('s2', 'acct-c', false, () => cur)).rejects.toThrow(/superseded/)
    expect(existsSync(join(homeC, rel))).toBe(false)

    unloadSpy.mockResolvedValueOnce(true)
    const out = await run('s3', 'acct-c')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexRunAccount inspects only relay flags.
    const kept = { relayId: 'r1', reattached: true } as NonNullable<
      CodexAppServerConnection['relay']
    >
    const freshC = {
      kind: 'fresh',
      route: 'managed',
      accountId: 'acct-c',
      accountHome: xHome(homeC)
    }
    expect([
      out.codexHome,
      out.resumeThreadId,
      out.launchAccount,
      existsSync(join(homeC, rel)),
      codexLaunch.codexRunAccount(out),
      codexLaunch.codexRunAccount(out, { relay: kept })
    ]).toEqual([
      homeC,
      tid,
      { route: 'managed', accountId: 'acct-c', codexHome: homeC },
      true,
      freshC,
      { kind: 'kept' }
    ])
  })

  it('preserves omitted-target Claude cancellation and fails closed on unsupported providers, kept relays, and retained owners', async () => {
    const cHome = join(mkRoot('orca-claude-f2-'), '.claude')
    const { base, tok, rec } = claudeRecWith(mC('acct-b', cHome))
    const resolveC = composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      sources(rec, cHome),
      claudeRes.claudeStructuredLaunchPart({
        resolveLaunchArgs: () => [],
        resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
        resolveAuthPolicy: () => ({ account: 'system', env: {} })
      })
    )
    const runC = (t?: string | null) =>
      resolveC({
        identity: jId(rec.sessionId, rec.location.workspaceId, 'claude'),
        spawnToken: 'tok-c',
        start: { startedFor: 'm1', passive: false, current: () => false },
        ...(t !== undefined ? { targetAccountId: t } : {})
      })
    await expect(runC()).resolves.toMatchObject({ claudeConfigDir: cHome })
    vi.spyOn(relays, 'keptRunningProviderRelayPid').mockReturnValue(4242)
    vi.spyOn(relays, 'keptProviderRelaySpawnToken').mockReturnValue(tok)
    await expect(runC('acct-a')).rejects.toMatchObject(FAIL)
    await expect(runC(null)).rejects.toMatchObject(FAIL)
    expect(() => assertKeptClaudeAgentMatchesTarget(rec, 'acct-b')).not.toThrow()

    const acpAcquire = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checks pre-mint refusal only.
    const acpIn = {
      adapter: { acquire: acpAcquire, close: vi.fn() },
      params: hostData.hostTestAttachParams(null),
      targetAccountId: 'acct-a'
    } as unknown as AttachFlowInput
    const acpRec = {
      ...base,
      provider: 'acp' as const,
      lease: { ...base.lease, reservedSpawnToken: 'tok-acp' }
    }
    await expect(acquireOwner(acpIn, acpRec)).rejects.toMatchObject(FAIL)
    expect(acpAcquire).not.toHaveBeenCalled()

    const S = hostData.HOST_TEST_SESSION
    const p0 = hostData.hostTestAttachParams(null)
    const params = hostData.hostTestAttachParams(null, {
      envelope: { ...p0.envelope, clientOperationId: `1800000000000-${'a'.repeat(32)}` }
    })
    const launchAccount = {
      kind: 'fresh' as const,
      route: 'managed' as const,
      accountId: 'acct-b',
      accountHome: xHome('/profiles/b')
    }
    const rig = await qRig.createQueuedMessageTestRig({
      attach: params,
      wrapAdapter: (ad) => ({
        ...ad,
        acquire: async (i) => ({ ...(await ad.acquire(i)), launchAccount })
      })
    })
    try {
      const { host } = rig
      const { sessions, lifetime } = host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(S)?.child?.phase).toBe('ready'))
      const attach = (t: string | null) =>
        host.attach(qRig.QUEUED_RIG_CALLER, params, { targetAccountId: t })
      const bad = { ok: false, refusal: { details: FAIL } }
      expect([await attach('acct-a'), await attach(null), await attach('acct-b')]).toMatchObject([
        bad,
        bad,
        { ok: true }
      ])
      await host.serialize(S, () => lifetime.stopAgent(S, { cause: 'evict', resting: true }))
      expect([await attach('acct-a'), await attach('acct-b')]).toMatchObject([bad, { ok: true }])
    } finally {
      await rig.dispose()
    }
  })
})
