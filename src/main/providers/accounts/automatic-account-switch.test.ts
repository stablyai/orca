import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { fetchInactiveClaudeAccountUsage } from '../../rate-limits/providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../../rate-limits/providers/codex/codex-fetcher'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import {
  automaticAccountSwitchAfter,
  dismissAutomaticAccountSwitchCuts
} from '../../../shared/settings/host-owned-settings'
import { automaticSwitchOutMarker, automaticSwitchStopMarker } from './automatic-switch-onward'
import {
  automaticSwitchCutIdentity,
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit,
  type AutomaticAccountSwitchCut
} from './automatic-account-switch'
import { HostAccountMutationQueue } from './host-account-mutation-queue'

vi.mock('../../rate-limits/providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../../rate-limits/providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.mocked(fetchCodexRateLimits).mockReset()
  vi.mocked(fetchInactiveClaudeAccountUsage).mockReset()
  installClaudeProfileRouter(undefined)
})

function codexSubscription(email: string, accountId: string): string {
  const idToken = [
    encodeJwtPart({ alg: 'none', typ: 'JWT' }),
    encodeJwtPart({
      email,
      'https://api.openai.com/auth': { workspace_account_id: `ws-${accountId}` }
    }),
    ''
  ].join('.')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: `provider-${accountId}`,
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      id_token: idToken
    }
  })
}

function makeCodexFixture(root: string, ids: readonly string[], sourceHome?: string) {
  installFakeAppEnvironment({ getPath: () => root })
  const accounts: CodexManagedAccount[] = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    managedHomePath: createManagedAuth(root, id, codexSubscription(`${id}@example.test`, id)),
    providerAccountId: `provider-${id}`,
    workspaceAccountId: `ws-${id}`,
    workspaceLabel: null,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    lastAuthenticatedAt: NOW - HOUR
  }))
  const rolloutDir = join(sourceHome ?? accounts[0].managedHomePath, 'sessions', '2026', '12', '07')
  mkdirSync(rolloutDir, { recursive: true })
  const transcriptPath = join(rolloutDir, 'rollout-2026-12-07T00-00-00-fixture.jsonl')
  writeFileSync(transcriptPath, '{}\n')
  const settings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexManagedAccounts: accounts,
    activeCodexManagedAccountId: ids[0],
    activeCodexManagedAccountIdsByRuntime: { host: ids[0], wsl: {} },
    providerAccountOrder: { codex: [...ids] }
  }
  return { settings, accounts, transcriptPath }
}

function makeRateLimits(accounts: readonly CodexManagedAccount[], activeId: string) {
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver(() => 'enabled')
  service.setInactiveCodexAccountsResolver(() =>
    accounts
      .filter((account) => account.id !== activeId)
      .map((account) => ({
        id: account.id,
        readingAccount: { accountId: account.id, runtime: 'host' as const, wslDistro: null },
        resolveHome: () => ({ kind: 'ready' as const, managedHomePath: account.managedHomePath })
      }))
  )
  return service
}

function makeCut(homePath: string, turnItemId: string, now: number): AutomaticAccountSwitchCut {
  const home = { variable: 'CODEX_HOME' as const, path: homePath }
  return {
    id: 'chat-1',
    record: agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'codex',
      accountHome: home
    }),
    home,
    cut: {
      chain: 0,
      fence: 1,
      turnItemId,
      turnEndedAt: now - 1_000,
      resetsAt: now + HOUR
    }
  }
}

it('picks an unread Codex candidate in order without switch-time probes or retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-dead-login-'))
  try {
    let { settings, transcriptPath } = makeCodexFixture(root, ['first', 'unread', 'third'])
    const home = {
      variable: 'CODEX_HOME' as const,
      path: settings.codexManagedAccounts[0].managedHomePath
    }
    const checkedHomes: string[] = []
    vi.mocked(fetchCodexRateLimits).mockImplementation(async (options) => {
      checkedHomes.push(options?.readingAccount?.accountId ?? 'unknown')
      return {
        provider: 'codex',
        session: null,
        weekly: null,
        updatedAt: NOW,
        error: 'should not be called during automatic switch',
        status: 'error',
        usageMetadata: { readingAccount: options?.readingAccount }
      }
    })

    let selectOverride:
      | ((
          id: string,
          beforeCommit: (stillIdle: () => boolean) => void
        ) => Promise<{ activeAccountId: string | null } | undefined>)
      | undefined
    let useFakeClock = false
    const runSwitch = (rateLimits: RateLimitService | null, turnItemId: string, now: number) =>
      switchAccountAfterLimit(
        {
          provider: 'codex',
          cuts: [makeCut(home.path, turnItemId, now)],
          isCurrent: () => true,
          commitAtCut: async (_cut, run) => run()
        },
        {
          lane: MANAGED_ACCOUNT_LANES.codex,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits,
          launchEnv: () => ({}),
          launchHome: async () => home,
          transcript: async () => transcriptPath,
          canPrepare: () => true,
          select: async (id, beforeCommit) => {
            if (selectOverride) {
              return selectOverride(id, beforeCommit)
            }
            beforeCommit(() => true)
            settings = {
              ...settings,
              activeCodexManagedAccountId: id,
              activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
            }
            return { activeAccountId: id }
          },
          now: () => (useFakeClock ? Date.now() : now)
        }
      )

    const rl = makeRateLimits(settings.codexManagedAccounts, 'first')
    const host = { runtime: 'host' as const, wslDistro: null }
    rl['inactiveCodexCache'].set('unread', {
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: NOW - 1_000,
      error: '401',
      status: 'error',
      usageMetadata: {
        failureKind: 'stale-token',
        readingAccount: { accountId: 'unread', ...host }
      }
    })
    expect(await runSwitch(rl, 'turn-1', NOW)).toMatchObject({ movedTo: 'unread@example.test' })
    expect(checkedHomes).toEqual([])
    const proto = Object.getPrototypeOf(rl)
    const spies = ['fetchCodexOnly', 'fetchClaudeOnly', 'fetchAntigravityOnly'].map((m) =>
      vi.spyOn(proto, m).mockResolvedValue(undefined)
    )
    const states = await Promise.all([
      rl.refreshForCodexAccountChange('first', host, { skipFetch: true }),
      rl.refreshForClaudeAccountChange('first', host, { skipFetch: true }),
      rl.refreshForAntigravityAccountChange(host, { outgoingAccountId: 'first', skipFetch: true })
    ])
    expect([states[0].codex, states[1].claude, states[2].antigravity]).toEqual([null, null, null])
    expect(spies.map((s) => s.mock.calls.length)).toEqual([0, 0, 0])
    await Promise.all([
      rl.refreshCodexForTarget(host, true),
      rl.refreshClaudeForTarget(host, true),
      rl.refreshAntigravity()
    ])
    expect(spies.map((s) => s.mock.calls.length)).toEqual([1, 1, 1])
    rl.stop()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    useFakeClock = true
    settings = {
      ...settings,
      activeCodexManagedAccountId: 'first',
      activeCodexManagedAccountIdsByRuntime: { host: 'first', wsl: {} },
      accountCooldowns: {},
      automaticAccountSwitchHandledCuts: {}
    }
    const entered = Promise.withResolvers<void>()
    selectOverride = (_id, bc) => (bc(() => true), entered.resolve(), new Promise(() => {}))
    const pending = runSwitch(null, 'turn-hang', NOW)
    await entered.promise
    await vi.advanceTimersByTimeAsync(16_000)
    expect(await pending).toBeUndefined()
    expect(settings.accountCooldowns?.codex?.['v1:m:first:all']).toBe(NOW + HOUR)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('does not cache a Claude stale-token check reading so a later switch within 30 min still picks that idle account', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-claude-stale-'))
  try {
    const ids = ['first', 'idle']
    let settings = {
      ...getDefaultSettings(root),
      automaticAccountSwitching: true,
      claudeManagedAccounts: ids.map((id) => ({
        id,
        email: `${id}@example.test`,
        authMethod: 'subscription-oauth' as const,
        managedAuthPath: '',
        createdAt: NOW - HOUR,
        updatedAt: NOW - HOUR,
        lastAuthenticatedAt: NOW - HOUR
      })),
      activeClaudeManagedAccountId: 'first',
      activeClaudeManagedAccountIdsByRuntime: { host: 'first', wsl: {} },
      providerAccountOrder: { claude: ids }
    }
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: root,
      userHome: root,
      env: {}
    })
    installClaudeProfileRouter(router)
    const firstHome = router.accountHome('first')
    const projects = join(firstHome, 'projects')
    const transcriptPath = join(projects, 'session.jsonl')
    mkdirSync(projects, { recursive: true })
    writeFileSync(transcriptPath, '{}\n')
    for (const id of ids) {
      const folder = router.accountHome(id)
      mkdirSync(folder, { recursive: true })
      writeFileSync(
        claudeStateFile(folder, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      writeFileSync(
        join(folder, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
      if (id !== 'first') {
        symlinkSync(projects, join(folder, 'projects'), 'junction')
      }
    }
    vi.mocked(fetchInactiveClaudeAccountUsage).mockResolvedValue({
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: NOW,
      error: 'Claude usage updates the next time Claude runs.',
      status: 'error',
      usageMetadata: { failureKind: 'stale-token' }
    })
    const rateLimits = new RateLimitService()
    rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
    rateLimits.setClaudeOAuthUsageEnabledResolver(() => true)
    rateLimits.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])
    const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: firstHome }
    const runSwitch = (turnItemId: string, now: number) =>
      switchAccountAfterLimit(
        {
          provider: 'claude',
          cuts: [
            {
              id: 'chat-claude',
              record: agentSessionRecordFixture({
                sessionId: 'chat-claude',
                provider: 'claude',
                accountHome: home
              }),
              home,
              cut: {
                chain: 0,
                fence: 1,
                turnItemId,
                turnEndedAt: now - 1_000,
                resetsAt: now + HOUR
              }
            }
          ],
          isCurrent: () => true,
          commitAtCut: async (_cut, run) => run()
        },
        {
          lane: MANAGED_ACCOUNT_LANES.claude,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits,
          launchEnv: () => ({}),
          launchHome: async () => home,
          transcript: async () => transcriptPath,
          canPrepare: () => true,
          select: async (id, beforeCommit) => {
            beforeCommit(() => true)
            settings = {
              ...settings,
              activeClaudeManagedAccountId: id,
              activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
            }
            return { activeAccountId: id }
          },
          now: () => now
        }
      )

    expect(await runSwitch('turn-1', NOW)).toMatchObject({ movedTo: 'idle@example.test' })
    expect(fetchInactiveClaudeAccountUsage).not.toHaveBeenCalled()

    settings = {
      ...settings,
      activeClaudeManagedAccountId: 'first',
      activeClaudeManagedAccountIdsByRuntime: { host: 'first', wsl: {} },
      accountCooldowns: {}
    }
    expect(await runSwitch('turn-2', NOW + 60_000)).toMatchObject({ movedTo: 'idle@example.test' })
    expect(fetchInactiveClaudeAccountUsage).not.toHaveBeenCalled()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('hops onward on a signed-out continue (A->B->C), stops with :stop when C fails, and respects manual floor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-onward-switch-'))
  try {
    const fixture = makeCodexFixture(root, ['a', 'b', 'c'])
    let settings = fixture.settings
    const rateLimits = makeRateLimits(fixture.accounts, 'a')
    vi.mocked(fetchCodexRateLimits).mockResolvedValue({
      provider: 'codex',
      status: 'ok',
      error: null,
      updatedAt: NOW,
      session: null,
      weekly: null,
      buckets: [
        {
          id: 'primary',
          name: 'Primary',
          usedPercent: 10,
          resetsAt: NOW + HOUR,
          windowMinutes: 300,
          resetDescription: ''
        }
      ]
    })
    const mutationQueue = new HostAccountMutationQueue('codex', {
      getSettings: () => settings,
      updateSettings: (patch) => {
        settings = { ...settings, ...patch }
      }
    })
    const markSignedOut = (accountId: string, signedOutAt: number) =>
      mutationQueue.person(async () => {
        settings = {
          ...settings,
          codexManagedAccounts: settings.codexManagedAccounts.map((a) =>
            a.id === accountId ? { ...a, signedOutAt } : a
          )
        }
      })
    const runSwitch = (cut: AutomaticAccountSwitchCut, now: number) =>
      switchAccountAfterLimit(
        {
          provider: 'codex',
          cuts: [cut],
          isCurrent: () => true,
          commitAtCut: async (_cut, run) => run()
        },
        {
          lane: MANAGED_ACCOUNT_LANES.codex,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits,
          markSignedOut,
          launchEnv: () => ({}),
          launchHome: async () => {
            const active = settings.codexManagedAccounts.find(
              (a) => a.id === settings.activeCodexManagedAccountId
            )!
            return { variable: 'CODEX_HOME', path: active.managedHomePath }
          },
          transcript: async () => fixture.transcriptPath,
          canPrepare: mutationQueue.idle,
          select: async (id, beforeCommit) => {
            beforeCommit(() => true)
            settings = {
              ...settings,
              activeCodexManagedAccountId: id,
              activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
            }
            return { activeAccountId: id }
          },
          now: () => now
        }
      )

    const cutA = makeCut(fixture.accounts[0].managedHomePath, 'turn-1', NOW)
    const cutId = automaticSwitchCutIdentity(cutA.id, cutA.cut)
    expect(await runSwitch(cutA, NOW)).toMatchObject({ movedTo: 'b@example.test' })
    expect(settings.activeCodexManagedAccountId).toBe('b')

    // B fails sign-in on continue -> marks B signedOutAt (no cooldown for B), saves :out:b, moves to C.
    const onwardB: AutomaticAccountSwitchCut = {
      ...cutA,
      home: { variable: 'CODEX_HOME', path: fixture.accounts[1].managedHomePath },
      launchedAccountId: 'b',
      onward: { accountId: 'b', signedOutAt: NOW + 1_000 }
    }
    expect(await runSwitch(onwardB, NOW + 2_000)).toMatchObject({
      movedFrom: 'b@example.test',
      movedTo: 'c@example.test',
      hop: 1
    })
    expect(settings.activeCodexManagedAccountId).toBe('c')
    expect(settings.codexManagedAccounts.find((a) => a.id === 'b')?.signedOutAt).toBe(NOW + 1_000)
    expect(settings.accountCooldowns?.codex?.b).toBeUndefined()
    expect(settings.automaticAccountSwitchHandledCuts?.codex).toContain(
      automaticSwitchOutMarker(cutId, 'b')
    )

    // C also fails sign-in -> marks C signedOutAt, saves :stop, returns stop reason, no further switch.
    const onwardC: AutomaticAccountSwitchCut = {
      ...cutA,
      home: { variable: 'CODEX_HOME', path: fixture.accounts[2].managedHomePath },
      launchedAccountId: 'c',
      onward: { accountId: 'c', signedOutAt: NOW + 3_000 }
    }
    expect(await runSwitch(onwardC, NOW + 4_000)).toMatchObject({
      reasons: [{ onwardFrom: 'c@example.test', hop: 2 }]
    })
    expect(settings.codexManagedAccounts.find((a) => a.id === 'c')?.signedOutAt).toBe(NOW + 3_000)
    expect(settings.automaticAccountSwitchHandledCuts?.codex).toContain(
      automaticSwitchStopMarker(cutId)
    )
    expect(await runSwitch(onwardC, NOW + 5_000)).toBeUndefined()

    // Manual pick (floor moves past turnEndedAt) prevents any onward hop.
    const cutManual = makeCut(fixture.accounts[0].managedHomePath, 'turn-manual', NOW + 10_000)
    const manualId = automaticSwitchCutIdentity(cutManual.id, cutManual.cut)
    settings = {
      ...settings,
      activeCodexManagedAccountId: 'b',
      activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
      codexManagedAccounts: fixture.accounts,
      automaticAccountSwitchHandledCuts: { codex: [manualId] },
      ...dismissAutomaticAccountSwitchCuts(settings, ['codex'], NOW + 20_000)
    }
    expect(
      await runSwitch(
        {
          ...cutManual,
          launchedAccountId: 'b',
          onward: { accountId: 'b', signedOutAt: NOW + 15_000 }
        },
        NOW + 25_000
      )
    ).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('ban-safety proof: zero switch-driven HTTP, CLI shim, or credential writes; manual pick & late rollback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-auto-switch-ban-safety-'))
  const shimBin = join(root, 'bin')
  const shimLog = join(root, 'cli-invocations.log')
  mkdirSync(shimBin, { recursive: true })
  for (const bin of ['agy', 'codex', 'claude']) {
    writeFileSync(join(shimBin, bin), `#!/bin/sh\necho "${bin} $*" >> "${shimLog}"\nexit 1\n`, {
      mode: 0o755
    })
  }
  let httpHits = 0
  const server = createServer((_req, res) => {
    httpHits += 1
    res.writeHead(500).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const baseUrl = `http://127.0.0.1:${addr && typeof addr === 'object' ? addr.port : 0}`
  const rl = new RateLimitService()
  try {
    const fixture = makeCodexFixture(root, ['a', 'b', 'c'])
    const authBPath = join(fixture.accounts[1].managedHomePath, 'auth.json')
    const authBefore = readFileSync(authBPath, 'utf8')
    rl.setProviderUsagePolicyResolver(() => 'enabled')
    const proto = Object.getPrototypeOf(rl)
    const codexFetch = vi.spyOn(proto, 'fetchCodexOnly').mockResolvedValue(undefined)
    const claudeFetch = vi.spyOn(proto, 'fetchClaudeOnly').mockResolvedValue(undefined)
    const agyFetch = vi.spyOn(proto, 'fetchAntigravityOnly').mockResolvedValue(undefined)
    let settings = fixture.settings
    const runBanSwitch = (
      turnId: string,
      now: () => number,
      over: Partial<Parameters<typeof switchAccountAfterLimit>[1]>
    ) =>
      switchAccountAfterLimit(
        {
          provider: 'codex',
          cuts: [makeCut(fixture.accounts[0].managedHomePath, turnId, now())],
          isCurrent: () => true,
          commitAtCut: (_t, run) => run()
        },
        {
          lane: MANAGED_ACCOUNT_LANES.codex,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits: rl,
          launchEnv: () => ({
            PATH: `${shimBin}:${process.env.PATH ?? ''}`,
            OPENAI_BASE_URL: baseUrl,
            ANTHROPIC_BASE_URL: baseUrl
          }),
          launchHome: async () => ({
            variable: 'CODEX_HOME',
            path: fixture.accounts[0].managedHomePath
          }),
          transcript: async () => fixture.transcriptPath,
          canPrepare: () => true,
          select: vi.fn(),
          now,
          ...over
        }
      )
    expect(
      await runBanSwitch('turn-ban', () => NOW, {
        select: async (id, beforeCommit) => {
          beforeCommit(() => true)
          await rl.refreshForCodexAccountChange('a', undefined, { skipFetch: true })
          await rl.refreshForClaudeAccountChange('a', undefined, { skipFetch: true })
          await rl.refreshForAntigravityAccountChange(undefined, { skipFetch: true })
          return { activeAccountId: id }
        }
      })
    ).toMatchObject({ movedTo: 'b@example.test' })
    expect([httpHits, readFileSync(authBPath, 'utf8')]).toEqual([0, authBefore])
    expect(() => readFileSync(shimLog, 'utf8')).toThrow()
    expect([codexFetch, claudeFetch, agyFetch].every((s) => s.mock.calls.length === 0)).toBe(true)
    expect(
      await runBanSwitch('turn-manual-race', () => NOW + 1_000, {
        launchHome: async () => {
          settings = {
            ...settings,
            activeCodexManagedAccountId: 'c',
            activeCodexManagedAccountIdsByRuntime: { host: 'c', wsl: {} }
          }
          return { variable: 'CODEX_HOME', path: fixture.accounts[0].managedHomePath }
        }
      })
    ).toBeUndefined()
    expect(settings.activeCodexManagedAccountId).toBe('c')
    agyFetch.mockImplementationOnce(() => new Promise(() => {}))
    await rl.refreshForAntigravityAccountChange(undefined)
    let rejectLateSelect!: (err: Error) => void
    let clockNow = NOW + 2_000
    settings = makeCodexFixture(root, ['a', 'b', 'c']).settings
    expect(
      await runBanSwitch('turn-late-reject', () => clockNow, {
        select: (_id, beforeCommit) => {
          beforeCommit(() => true)
          clockNow += 20_000
          return new Promise((_res, rej) => {
            rejectLateSelect = rej
          })
        }
      })
    ).toBeUndefined()
    expect(settings.accountCooldowns?.codex?.['v1:m:a:all']).toBeGreaterThan(NOW)
    rejectLateSelect(new Error('late pre-publish failure'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settings.accountCooldowns?.codex?.['v1:m:a:all']).toBeUndefined()
  } finally {
    rl.stop()
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['personal', null])(
  'rearms an existing Codex stop on %s and continues the same thread on Team',
  async (source) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-codex-rearm-'))
    try {
      const systemHome = source ? undefined : join(root, '.codex')
      const { settings, accounts, transcriptPath } = makeCodexFixture(
        root,
        source ? [source, 'team'] : ['team'],
        systemHome
      )
      const team = accounts.at(-1)!
      const resetsAt = NOW + HOUR
      const now = () => NOW + 1000
      let state: ReturnType<typeof getDefaultSettings> = {
        ...settings,
        automaticAccountSwitching: false,
        nativeChatAutoContinueAfterUsageLimit: false,
        activeCodexManagedAccountId: source,
        activeCodexManagedAccountIdsByRuntime: { host: source, wsl: {} }
      }
      const getSettings = () => state
      const patch = (fields: Partial<typeof state>) => {
        state = { ...state, ...fields }
      }
      const selected = () => ({
        variable: 'CODEX_HOME' as const,
        path:
          state.activeCodexManagedAccountId === team.id
            ? team.managedHomePath
            : (systemHome ?? accounts[0].managedHomePath)
      })
      const rateLimits = makeRateLimits(accounts, source ?? 'system')
      vi.mocked(fetchCodexRateLimits).mockResolvedValue({
        provider: 'codex',
        status: 'ok',
        updatedAt: NOW,
        error: null,
        weekly: null,
        session: { usedPercent: 36, resetsAt, windowMinutes: 300, resetDescription: null }
      })
      const adapter: AutomaticSwitchAdapter = {
        provider: 'codex',
        label: 'Codex',
        idle: () => true,
        stateKey: () => '',
        after: () => automaticAccountSwitchAfter(state, 'codex'),
        switch: (request) =>
          switchAccountAfterLimit(
            { ...request, provider: 'codex' },
            {
              lane: MANAGED_ACCOUNT_LANES.codex,
              settings: getSettings,
              saveState: patch,
              rateLimits,
              now,
              launchEnv: () => ({}),
              launchHome: async () => selected(),
              transcript: async () => transcriptPath,
              canPrepare: () => true,
              select: async (id, beforeCommit) => {
                beforeCommit(() => true)
                patch({
                  activeCodexManagedAccountId: id,
                  activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
                })
                return { activeAccountId: id }
              }
            }
          )
      }
      const rig = await createQueuedMessageTestRig({
        restartable: true,
        attach: { accountHome: selected() },
        acquiredAccountHome: selected,
        now,
        usageLimitAutoContinue: {
          ...usageLimitAutoContinueSwitchDeps(getSettings, () => null, patch),
          isAccountSwitchingEnabled: () => true,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {},
          automaticSwitchAdapters: new Map([['codex', adapter]])
        }
      })
      try {
        const { host, store, dispatch } = rig
        host.deps.launchAccountHome = async () => selected()
        const record = () => store.getRecord(SESSION)!
        await eventually(() =>
          expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
        )
        await host.setSessionTabVisibility(SESSION, true)
        const { journal } = await host.conversation(SESSION)
        const thread = record().providerHandleChain.at(-1)!.handle.nativeId
        const turnItemId = agentJournalItemKey({
          provider: 'orca',
          clientMessageId: 'usage-limited'
        })
        await appendUsageLimitedTurn(journal, {
          fence: record().lease.runtimeFence,
          resetsAt,
          at: NOW + 10
        })
        patch({
          automaticAccountSwitching: true,
          automaticAccountSwitchFloors: { codex: NOW + 500 }
        })
        await host.usageLimitContinue.tick()
        expect(dispatch).not.toHaveBeenCalled()
        expect(state.activeCodexManagedAccountId).toBe(source)
        const writes = vi.spyOn(journal, 'write')
        await host.usageLimitContinue.resume({ sessionId: SESSION, turnItemId, resetsAt })
        await host.usageLimitContinue.tick()
        await eventually(() => expect(dispatch).toHaveBeenCalledTimes(1))
        const [{ clientMessageId }] = dispatch.mock.calls[0]
        expect(
          writes.mock.calls.some(
            ([op]) =>
              op.kind === 'send-admission' &&
              op.continuationOfTurnItemId === turnItemId &&
              op.input.clientMessageId === clientMessageId
          )
        ).toBe(true)
        expect(state.activeCodexManagedAccountId).toBe(team.id)
        expect(record().launchedAccount?.accountHome).toEqual(selected())
        expect(record().providerHandleChain.at(-1)?.handle.nativeId).toBe(thread)
        await rig.settleAccepted(clientMessageId, 'continued')
      } finally {
        await rig.dispose()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it('records the limit of a chat bound to its own account without moving the selection', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-bound-chat-'))
  let { settings, transcriptPath } = makeCodexFixture(root, ['first', 'second'])
  const path = settings.codexManagedAccounts[0].managedHomePath
  const proof = { sourceProof: { kind: 'managed' as const, accountId: 'first' } }
  const cuts = [{ ...makeCut(path, 'turn-bound', NOW), ...proof }]
  const select = vi.fn()
  await switchAccountAfterLimit(
    {
      provider: 'codex',
      cuts,
      stays: () => true,
      isCurrent: () => true,
      commitAtCut: (_c, run) => run()
    },
    {
      lane: MANAGED_ACCOUNT_LANES.codex,
      settings: () => settings,
      saveState: (patch) => void (settings = { ...settings, ...patch }),
      rateLimits: null,
      launchEnv: () => ({}),
      launchHome: async () => ({ variable: 'CODEX_HOME' as const, path }),
      transcript: async () => transcriptPath,
      canPrepare: () => true,
      select,
      now: () => NOW
    }
  )
  rmSync(root, { recursive: true, force: true })
  expect(select).not.toHaveBeenCalled()
  expect(settings.accountCooldowns?.codex?.['v1:m:first:all']).toBe(NOW + HOUR)
})
