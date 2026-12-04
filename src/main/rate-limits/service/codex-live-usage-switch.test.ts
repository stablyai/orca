import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { MANAGED_HOME_MARKER } from '../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { providerLiveUsageAccounts } from '../../providers/accounts/provider-live-usage-accounts'
import { switchAccountAfterLimit } from '../../providers/accounts/automatic-account-switch'
import { usageLimitAccountSources } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { CodexTurnFailures } from '../../codex/structured/journal/codex-turn-failures'
import { CODEX_JOURNAL_ADMITTED } from '../../codex/structured/journal/codex-structured-journal-contracts'
import { codexLaunchAccountRateLimits } from '../../codex/structured/catalog/codex-usage-limits'
import { readCodexSessionAccountUsage } from '../../codex/structured/session-lifecycle/codex-session-account-usage'
import type { CodexSession } from '../../codex/structured/session-lifecycle/codex-structured-session-state'
import {
  codexAccountRateLimitNotifications,
  tagAccountRateLimitsRevision
} from '../providers/codex/codex-rate-limit-window-classification'
import {
  recordCodexSharedLeaseAccountRateLimits,
  sessionCodexRateLimits
} from '../../codex/app-server/shared-servers/codex-shared-server-start'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import {
  chat,
  fakeCodex,
  launch as sharedLaunch
} from '../../codex/app-server/shared-servers/codex-shared-server-pool-fixture'
import { RateLimitService } from './rate-limit-service'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalStatusItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const NOW = Date.parse('2026-06-02T12:00:00Z')
const RESET_MS = NOW + 3_600_000
const RESET_SECS = RESET_MS / 1_000

async function writeCodexAuth(
  home: string,
  managedId: string,
  email: string,
  providerAccountId: string
): Promise<void> {
  await mkdir(home, { recursive: true })
  await writeFile(join(home, MANAGED_HOME_MARKER), managedId)
  await writeFile(
    join(home, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        access_token: 'fixture-access',
        refresh_token: 'fixture-refresh',
        account_id: providerAccountId,
        id_token: [
          Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
          Buffer.from(
            JSON.stringify({
              email,
              'https://api.openai.com/auth': { workspace_account_id: providerAccountId }
            })
          ).toString('base64url'),
          ''
        ].join('.')
      }
    })
  )
}

function codexRecord(home: string): AgentSessionRecord {
  return agentSessionRecordFixture({
    sessionId: 'codex-session-1',
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: home }
  })
}

it('separates hard Codex quota rejections from transient 429/benign updates and wakes host switch admission on live evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-live-switch-'))
  const accountsRoot = join(getAppEnvironment().getPath('userData'), 'codex-accounts')
  const idA = `codex-live-a-${Date.now()}`
  const idB = `codex-live-b-${Date.now()}`
  const homeA = join(accountsRoot, idA, 'home')
  const homeB = join(accountsRoot, idB, 'home')
  const rolloutPath = join(
    homeA,
    'sessions',
    '2026',
    '06',
    '02',
    'rollout-2026-06-02T12-00-00-fixture.jsonl'
  )
  const service = new RateLimitService()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  try {
    await writeCodexAuth(homeA, idA, 'a@example.test', 'prov-a')
    await writeCodexAuth(homeB, idB, 'b@example.test', 'prov-b')
    await mkdir(join(homeA, 'sessions', '2026', '06', '02'), { recursive: true })
    await writeFile(rolloutPath, '{}\n')
    let settings: GlobalSettings = {
      ...getDefaultSettings(root),
      experimentalAccountSwitching: true,
      automaticAccountSwitching: { acceptedAt: NOW - 10_000 },
      activeCodexManagedAccountId: idA,
      activeCodexManagedAccountIdsByRuntime: { host: idA, wsl: {} },
      providerAccountOrder: { codex: [idA, idB] },
      codexManagedAccounts: [
        {
          id: idA,
          email: 'a@example.test',
          providerAccountId: 'prov-a',
          workspaceAccountId: 'prov-a',
          managedHomePath: homeA,
          managedHomeRuntime: 'host',
          createdAt: NOW,
          updatedAt: NOW,
          lastAuthenticatedAt: NOW
        },
        {
          id: idB,
          email: 'b@example.test',
          providerAccountId: 'prov-b',
          workspaceAccountId: 'prov-b',
          managedHomePath: homeB,
          managedHomeRuntime: 'host',
          createdAt: NOW,
          updatedAt: NOW,
          lastAuthenticatedAt: NOW
        }
      ]
    }
    service.setLiveUsageAccountResolver(providerLiveUsageAccounts(() => settings))
    service.setAccountUsageDeltasEnabled(() => settings.experimentalAccountSwitching === true)
    service.setProviderUsagePolicyResolver(() => 'enabled')
    const reportA = service.bindCodexRateLimits(homeA)
    const reportB = service.bindCodexRateLimits(homeB)
    expect(reportA).toBeTypeOf('function')
    expect(reportB).toBeTypeOf('function')

    const wakes: string[] = []
    service.onSwitchUsageChanged((provider) => wakes.push(provider))

    // 1. Benign rate-limit update (60%) and transient 429 produce no usageLimitReached cut and no switch.
    const rows: AgentJournalStatusItem[] = []
    const failures = new CodexTurnFailures({
      activeTurn: () => 'turn-1',
      append: (_threadId, _payload, frame) => {
        rows.push(frame.body)
        return CODEX_JOURNAL_ADMITTED
      }
    })
    const benignFrame = {
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 60, windowDurationMins: 300, resetsAt: RESET_SECS }
      }
    }
    failures.observe('notification:account/rateLimits/updated', benignFrame)
    reportA?.(benignFrame)
    const transient429 = {
      threadId: 't1',
      turnId: 'turn-1',
      willRetry: false,
      error: { message: 'Slow down', codexErrorInfo: 'rateLimitExceeded', additionalDetails: null }
    }
    failures.appendTerminal('notification:error', transient429, transient429, 't1')
    expect(rows.map((r) => r.failure?.kind)).toEqual(['providerUnavailable'])
    expect(service.usageReading('codex')?.session?.usedPercent).toBe(60)

    const sources = usageLimitAccountSources({
      rateLimits: () => service,
      settings: () => settings,
      shellEnvironment: async () => ({}),
      shellEnvironmentRevision: () => 1,
      claudeLaunchEnv: () => ({})
    })
    const record = codexRecord(homeA)
    const switches: string[] = []
    const trySwitch = () =>
      switchAccountAfterLimit(
        {
          provider: 'codex',
          cuts: [
            {
              id: record.sessionId,
              record,
              cut: {
                turnItemId: 'turn-hard',
                turnEndedAt: NOW,
                resetsAt: RESET_MS,
                chain: 0,
                fence: 1
              },
              home: { variable: 'CODEX_HOME', path: homeA }
            }
          ],
          isCurrent: () => true,
          commitAtCut: async (_cut, run) => run()
        },
        {
          settings: () => settings,
          saveHistory: (automaticAccountSwitchHistory) => {
            settings = { ...settings, automaticAccountSwitchHistory }
          },
          rateLimits: service,
          launchEnv: () => ({}),
          launchHome: async () => ({ variable: 'CODEX_HOME', path: homeA }),
          accountUsage: (home) => sources.accountUsage('codex', home),
          transcript: async () => rolloutPath,
          canPrepare: () => true,
          select: async (id, beforeCommit) => {
            beforeCommit(() => true)
            switches.push(id)
            return { activeAccountId: id }
          },
          now: () => NOW
        }
      )

    // Still at 60% -> not exhausted, no switch.
    expect(await trySwitch()).toBeUndefined()
    expect(switches).toEqual([])

    // 2. Hard quota rejection + live 100% on A, still no backup evidence -> no switch yet.
    const spentFrame = {
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: RESET_SECS }
      }
    }
    failures.observe('notification:account/rateLimits/updated', spentFrame)
    reportA?.(spentFrame)
    const hardError = {
      threadId: 't1',
      turnId: 'turn-2',
      willRetry: false,
      error: {
        message: 'You have hit your usage limit.',
        codexErrorInfo: 'usageLimitExceeded',
        additionalDetails: null
      }
    }
    failures.appendTerminal('notification:error', hardError, hardError, 't1')
    expect(rows.at(-1)?.failure?.kind).toBe('usageLimitReached')
    expect(await trySwitch()).toBeUndefined()
    expect(switches).toEqual([])

    // 3. Backup B emits live room (25%) -> wakes switch listener and admits switch A -> B with zero polling.
    wakes.length = 0
    reportB?.({
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: RESET_SECS }
      }
    })
    expect(wakes).toEqual(['codex'])
    expect(await trySwitch()).toBeDefined()
    expect(switches).toEqual([idB])
  } finally {
    service.stop()
    clock.mockRestore()
    await rm(root, { recursive: true, force: true })
    await rm(join(accountsRoot, idA), { recursive: true, force: true })
    await rm(join(accountsRoot, idB), { recursive: true, force: true })
  }
})

it('reports shared Codex server account/rateLimits/updated once per physical server across 100 chats', async () => {
  const { servers, pool } = fakeCodex()
  const reported: unknown[] = []
  const onAccountRateLimits = (params: unknown) => reported.push(params)
  await Promise.all(
    Array.from({ length: 100 }, (_, index) =>
      pool.open(
        sharedLaunch('/home/a/.codex'),
        { ...chat().handlers, onAccountRateLimits },
        { sessionId: `chat-${index}`, skillRoots: [] }
      )
    )
  )
  expect(servers).toHaveLength(1)
  servers[0]!.handlers.onAccountRateLimits?.({
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 88, windowDurationMins: 300, resetsAt: RESET_SECS }
    }
  })
  expect(reported).toHaveLength(1)
})

it('gates Codex live launch binding against WSL, remote hosts, custom commands, and API-key env', () => {
  const bind = vi.fn(() => vi.fn())
  const baseInput = {
    launch: { location: { executionHostId: 'local', wslDistro: null } }
  }
  const baseLaunch = {
    codexHome: '/home/a/.codex',
    env: { CODEX_HOME: '/home/a/.codex' }
  }
  expect(codexLaunchAccountRateLimits(baseInput, baseLaunch, bind)).toBeTypeOf('function')
  expect(
    codexLaunchAccountRateLimits(
      { launch: { location: { executionHostId: 'remote', wslDistro: null } } },
      baseLaunch,
      bind
    )
  ).toBeUndefined()
  expect(
    codexLaunchAccountRateLimits(
      { launch: { location: { executionHostId: 'local', wslDistro: 'Ubuntu' } } },
      baseLaunch,
      bind
    )
  ).toBeUndefined()
  expect(
    codexLaunchAccountRateLimits(baseInput, { ...baseLaunch, customCommand: true }, bind)
  ).toBeUndefined()
  for (const key of ['CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CHATGPT_BASE_URL']) {
    expect(
      codexLaunchAccountRateLimits(
        baseInput,
        { ...baseLaunch, env: { ...baseLaunch.env, [key]: 'override' } },
        bind
      )
    ).toBeUndefined()
  }
  for (const args of [
    ['-c', 'chatgpt_base_url="https://custom.example/backend-api"', 'app-server'],
    ['--config=model_provider=custom', 'app-server'],
    ['-c', 'openai_base_url="https://proxy.example"', 'app-server'],
    ['-p', 'custom-profile', 'app-server'],
    ['--profile=work', 'app-server']
  ]) {
    expect(codexLaunchAccountRateLimits(baseInput, { ...baseLaunch, args }, bind)).toBeUndefined()
  }
  expect(
    codexLaunchAccountRateLimits(
      baseInput,
      {
        ...baseLaunch,
        args: ['-c', 'model="gpt-5"', '-c', 'model_reasoning_effort="high"', 'app-server']
      },
      bind
    )
  ).toBeTypeOf('function')
})

it('publishes live account/rateLimits/read queries using read start time so mid-read frames win per field', async () => {
  const home = '/home/a/.codex'
  const received: unknown[] = []
  const requestDeferred = Promise.withResolvers<unknown>()
  let now = NOW
  const session = {
    codexHome: home,
    connection: {
      closed: false,
      request: vi.fn((method: string) => {
        if (method === 'account/read') {
          return Promise.resolve({ account: { type: 'chatgpt', email: 'a@example.test' } })
        }
        return requestDeferred.promise
      })
    },
    reportAccountRateLimits: (event: unknown) => received.push(event)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readCodexSessionAccountUsage reads only codexHome, connection, and reportAccountRateLimits.
  const fakeSession = session as unknown as CodexSession
  const sessions = new Map<string, CodexSession>([['codex-session-1', fakeSession]])
  const read = readCodexSessionAccountUsage(
    sessions,
    () => undefined,
    () => now
  )
  const pending = read(codexRecord(home), new AbortController().signal)
  now = NOW + 5_000
  requestDeferred.resolve({
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: RESET_SECS },
      secondary: { usedPercent: 45, windowDurationMins: 10080, resetsAt: RESET_SECS + 86_400 }
    }
  })
  await pending
  expect(received).toEqual([
    {
      payload: {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: RESET_SECS },
          secondary: { usedPercent: 45, windowDurationMins: 10080, resetsAt: RESET_SECS + 86_400 }
        }
      },
      observedAt: NOW
    }
  ])
})

it('merges overlapping active Codex fetch by field and routes account/rateLimits/updated through connection wrapper', async () => {
  const notifications: string[] = []
  const accountFrames: unknown[] = []
  const wrapped = codexAccountRateLimitNotifications({
    onAccountRateLimits: (params) => accountFrames.push(params),
    onNotification: (method) => notifications.push(method)
  })
  wrapped.onNotification?.('account/rateLimits/updated', { rateLimits: { limitId: 'codex' } })
  wrapped.onNotification?.('turn/started', {})
  expect(accountFrames).toEqual([{ rateLimits: { limitId: 'codex' } }])
  expect(notifications).toEqual(['account/rateLimits/updated', 'turn/started'])

  const service = new RateLimitService()
  const home = '/home/a/.codex'
  const account = { accountId: 'acct-a', runtime: 'host' as const, wslDistro: null }
  const started = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<ProviderRateLimits>()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  try {
    service.setAccountUsageDeltasEnabled(() => true)
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setLiveUsageAccountResolver(() => ({
      account,
      credentialRevision: 1,
      selectedOnHost: true
    }))
    service.setCodexHomePathResolver(() => ({
      kind: 'ready',
      codexHomePath: home,
      readingAccount: account
    }))
    vi.mocked(fetchCodexRateLimits).mockImplementationOnce(() => {
      started.resolve()
      return reading.promise
    })
    const report = service.bindCodexRateLimits(home)
    clock.mockReturnValue(NOW + 1_000)
    const fetch = service.refreshCodexForTarget({ runtime: 'host', wslDistro: null })
    await started.promise
    clock.mockReturnValue(NOW + 2_000)
    report?.({
      payload: {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 92, windowDurationMins: 300, resetsAt: RESET_SECS }
        }
      },
      observedAt: NOW + 2_000
    })
    clock.mockReturnValue(NOW + 3_000)
    reading.resolve({
      provider: 'codex',
      session: { usedPercent: 25, windowMinutes: 300, resetsAt: RESET_MS, resetDescription: null },
      weekly: {
        usedPercent: 48,
        windowMinutes: 10_080,
        resetsAt: RESET_MS + 86_400_000,
        resetDescription: null
      },
      planType: 'pro',
      rateLimitResetCredits: { availableCount: 1 },
      updatedAt: NOW + 3_000,
      error: null,
      status: 'ok',
      usageMetadata: { source: 'cli', readingAccount: account, attemptedAccount: account }
    })
    await fetch
    expect(service.usageReading('codex')).toMatchObject({
      session: { usedPercent: 92 },
      weekly: { usedPercent: 48 },
      planType: 'pro',
      rateLimitResetCredits: { availableCount: 1 },
      usageMetadata: { source: 'live-session', readingAccount: account }
    })
  } finally {
    service.stop()
    clock.mockRestore()
  }
})

it('does not let live Codex receipts suppress verified non-live polls and isolates shared servers across reauth and reattach', async () => {
  // 1. Live Codex frame must not suppress requestUsageReading (lastCodexCheckCompletedAt stays null until a poll finishes).
  const service = new RateLimitService()
  const home = '/home/a/.codex'
  const account = { accountId: 'acct-a', runtime: 'host' as const, wslDistro: null }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  try {
    service.setAccountUsageDeltasEnabled(() => true)
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setLiveUsageAccountResolver(() => ({
      account,
      credentialRevision: 'rev-1',
      selectedOnHost: true
    }))
    service.setCodexHomePathResolver(() => ({
      kind: 'ready',
      codexHomePath: home,
      readingAccount: account
    }))
    const report = service.bindCodexRateLimits(home)
    report?.({
      payload: {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: RESET_SECS }
        }
      },
      observedAt: NOW
    })
    expect(service.usageReading('codex')?.usageMetadata?.source).toBe('live-session')
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce({
      provider: 'codex',
      session: { usedPercent: 15, windowMinutes: 300, resetsAt: RESET_MS, resetDescription: null },
      weekly: null,
      updatedAt: NOW + 1_000,
      error: null,
      status: 'ok',
      usageMetadata: { source: 'cli', readingAccount: account, attemptedAccount: account }
    })
    expect(service.requestUsageReading('codex', { notWithinMs: 600_000 })).toBe(true)
    await vi.waitFor(() => {
      expect(service.usageReading('codex')?.usageMetadata?.source).toBe('cli')
    })
    expect(service.requestUsageReading('codex', { notWithinMs: 600_000 })).toBe(false)
  } finally {
    service.stop()
    clock.mockRestore()
  }

  // 2. Shared servers split on credential revision so reauth restores live pushes, and reattached servers suppress read reporting.
  const { servers, pool } = fakeCodex()
  const rev1Events: unknown[] = []
  const rev2Events: unknown[] = []
  const r1 = tagAccountRateLimitsRevision((p: unknown) => rev1Events.push(p), 'rev-1')
  const r2 = tagAccountRateLimitsRevision((p: unknown) => rev2Events.push(p), 'rev-2')
  const conn1 = await pool.open(
    sharedLaunch('/home/a/.codex'),
    { ...chat().handlers, onAccountRateLimits: r1 },
    { sessionId: 'chat-rev1', skillRoots: [], codexVersion: '0.155.0' }
  )
  const conn2 = await pool.open(
    sharedLaunch('/home/a/.codex'),
    { ...chat().handlers, onAccountRateLimits: r2 },
    { sessionId: 'chat-rev2', skillRoots: [], codexVersion: '0.155.0' }
  )
  expect(servers).toHaveLength(2)
  servers[1]!.handlers.onAccountRateLimits?.({
    rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300 } }
  })
  expect(rev1Events).toHaveLength(0)
  expect(rev2Events).toHaveLength(1)
  expect(sessionCodexRateLimits(conn1, { reportAccountRateLimits: r2 }, false)).toBe(r1)
  expect(sessionCodexRateLimits(conn2, { reportAccountRateLimits: r1 }, false)).toBe(r2)

  // Reattached/unbound shared lease yields undefined even for a brand-new chat joining it.
  recordCodexSharedLeaseAccountRateLimits(conn1, undefined)
  expect(sessionCodexRateLimits(conn1, { reportAccountRateLimits: r2 }, false)).toBeUndefined()
})
