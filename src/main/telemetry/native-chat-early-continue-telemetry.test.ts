import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { Store } from '../persistence/loading-store/store'
import type { UsageLimitSweepDeps } from '../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import type { HostUsageLimitCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { StructuredAgentSessionUsageLimitContinue } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue'
import { initTelemetry, shutdownTelemetry } from './client'
import { validate } from './validator'

type WireEvent = { event: string; properties: Record<string, unknown> }

const serverState = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_write_key'
  })
  return { url: '' }
})

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.4.324' }),
  hasAppEnvironment: () => true
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({
    fetch: (url: string, options: RequestInit) =>
      globalThis.fetch(url.replace('https://us.i.posthog.com', serverState.url), options)
  })
}))

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const RESET = NOW + 2 * HOUR
const ACCT_A = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/fixture/acct-a' }
const ACCT_B = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/fixture/acct-b' }

let server: Server
const wireEvents: WireEvent[] = []
const controllers: StructuredAgentSessionUsageLimitContinue[] = []

function makeStore(optedIn: boolean): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    telemetry: {
      installId: '11111111-1111-4111-8111-111111111111',
      optedIn,
      existedBeforeTelemetryRelease: false
    }
  }
  const stub = {
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
      return settings
    },
    getActivityBarPosition: () => 'left'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub covers the Store surface client.ts reads.
  return stub as unknown as Store
}

function reading(
  provider: 'claude' | 'codex',
  updatedAt: number,
  usedPercent: number
): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    updatedAt,
    session: { usedPercent, resetsAt: RESET, windowMinutes: 300, resetDescription: null },
    weekly: {
      usedPercent,
      resetsAt: NOW + 24 * HOUR,
      windowMinutes: 10_080,
      resetDescription: null
    },
    error: null
  }
}

function createHarness(opts: {
  provider: 'claude' | 'codex'
  cut: HostUsageLimitCut
  launchHome?: typeof ACCT_A
  accountKey?: string
  initialReading: ProviderRateLimits
}) {
  let clock = NOW
  let currentCut: HostUsageLimitCut | null = opts.cut
  let currentReading = opts.initialReading
  let sendCount = 0
  const id = 'chat-1'
  const host = {
    store: {
      hostId: 'local',
      getRecord: (sessionId: string) =>
        sessionId === id
          ? {
              sessionId,
              provider: opts.provider,
              location: { executionHostId: 'local', workspaceId: 'ws-1', wslDistro: null },
              accountHome: ACCT_A,
              launchedAccount: { fence: 1, accountHome: ACCT_A, route: 'managed', accountId: 'a' },
              lease: { runtimeFence: 1 }
            }
          : null,
      listVisibleSessionIds: () => [id],
      listBackgroundSessionIds: () => [],
      isSessionTabVisible: (sessionId: string) => sessionId === id,
      isSessionInBackground: () => false
    },
    launchAccountHome: async () => opts.launchHome ?? ACCT_A,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      accountUsage: async () => ({
        scope: opts.accountKey ?? 'acct-a',
        account: {
          key: opts.accountKey ?? 'acct-a',
          read: () => currentReading,
          refresh: () => false
        }
      })
    },
    logger: { warn: () => {}, error: () => {} }
  }
  const ctrl = new StructuredAgentSessionUsageLimitContinue({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture provides every host field read by the sweep.
    host: host as unknown as UsageLimitSweepDeps['host'],
    sessions: new Map([[id, {}]]),
    readLoadedCut: async () => currentCut,
    readSavedCut: async () => currentCut,
    serialize: async (_id, run) => run(),
    send: async (args) => {
      await args.beforeRun?.()
      sendCount += 1
      currentCut = null
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendUsageLimitContinue only checks result.ok.
      return { ok: true } as Awaited<ReturnType<UsageLimitSweepDeps['send']>>
    },
    publish: () => {},
    now: () => clock
  })
  controllers.push(ctrl)
  return {
    tickAt: async (
      at: number,
      next?: { cut?: HostUsageLimitCut | null; limits?: ProviderRateLimits }
    ) => {
      clock = at
      if (next && 'cut' in next) {
        currentCut = next.cut ?? null
      }
      if (next?.limits) {
        currentReading = next.limits
      }
      await ctrl.tick()
    },
    sends: () => sendCount
  }
}

async function flushEarlyEvents() {
  await shutdownTelemetry()
  return wireEvents
    .filter((entry) => entry.event === 'native_chat_early_continue')
    .map((entry) => ({
      provider: entry.properties.provider,
      named: entry.properties.named,
      result: entry.properties.result,
      sample_rate: entry.properties.sample_rate
    }))
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const json = raw[0] === 0x1f ? gunzipSync(raw) : raw
      const parsed = JSON.parse(json.toString()) as { batch?: WireEvent[] }
      if (Array.isArray(parsed.batch)) {
        wireEvents.push(...parsed.batch)
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  serverState.url = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  for (const envVar of [
    'DO_NOT_TRACK',
    'ORCA_TELEMETRY_DISABLED',
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION'
  ]) {
    vi.stubEnv(envVar, '')
  }
  wireEvents.length = 0
})

afterEach(async () => {
  controllers.splice(0).forEach((ctrl) => ctrl.dispose())
  await shutdownTelemetry()
  vi.unstubAllEnvs()
})

describe('native_chat_early_continue telemetry', () => {
  it('validates the schema strictly', () => {
    expect(
      validate('native_chat_early_continue', { provider: 'claude', named: false, result: 'sent' })
        .ok
    ).toBe(true)
    expect(
      validate('native_chat_early_continue', {
        provider: 'claude',
        named: false,
        result: 'sent',
        sessionId: 'secret'
      }).ok
    ).toBe(false)
  })

  it('sends once on same-account early continue and refused once on a fast chain>0 stop over loopback HTTP', async () => {
    initTelemetry(makeStore(true), () => {})
    const chat = createHarness({
      provider: 'claude',
      cut: { turnItemId: 'turn-1', resetsAt: RESET, turnEndedAt: NOW, chain: 0, fence: 1 },
      initialReading: reading('claude', NOW + 10_000, 0)
    })

    await chat.tickAt(NOW + 30_000)
    expect(chat.sends()).toBe(1)
    await chat.tickAt(NOW + 35_000)

    const refusal: HostUsageLimitCut = {
      turnItemId: 'turn-2',
      resetsAt: RESET,
      turnEndedAt: NOW + 45_000,
      chain: 1,
      fence: 1
    }
    await chat.tickAt(NOW + 50_000, { cut: refusal })
    await chat.tickAt(NOW + 60_000, { cut: refusal })

    expect(await flushEarlyEvents()).toEqual([
      { provider: 'claude', named: false, result: 'sent', sample_rate: undefined },
      { provider: 'claude', named: false, result: 'refused', sample_rate: undefined }
    ])
    expect(JSON.stringify(wireEvents)).not.toMatch(/chat-1|ws-1|acct-a|turn-1|turn-2/)
  })

  it('counts named early continues with named=true and ignores account switches and normal date continues', async () => {
    initTelemetry(makeStore(true), () => {})

    const namedEarly = createHarness({
      provider: 'codex',
      cut: {
        turnItemId: 'named-1',
        window: 'session',
        resetsAt: RESET,
        turnEndedAt: NOW,
        chain: 0,
        fence: 1
      },
      initialReading: reading('codex', NOW + 10_000, 0)
    })
    await namedEarly.tickAt(NOW + 30_000)
    expect(namedEarly.sends()).toBe(1)
    // A stop more than 10 minutes later is not a fast refusal.
    await namedEarly.tickAt(NOW + 30_000 + 11 * 60_000, {
      cut: {
        turnItemId: 'named-late',
        window: 'session',
        resetsAt: RESET,
        turnEndedAt: NOW + 30_000 + 11 * 60_000,
        chain: 1,
        fence: 1
      }
    })

    const switched = createHarness({
      provider: 'claude',
      cut: {
        turnItemId: 'switch-1',
        window: 'session',
        resetsAt: RESET,
        turnEndedAt: NOW,
        chain: 0,
        fence: 1
      },
      launchHome: ACCT_B,
      accountKey: 'acct-b',
      initialReading: reading('claude', NOW + 10_000, 0)
    })
    await switched.tickAt(NOW + 30_000)
    expect(switched.sends()).toBe(1)

    const atDate = createHarness({
      provider: 'claude',
      cut: {
        turnItemId: 'normal-1',
        window: 'session',
        resetsAt: RESET,
        turnEndedAt: NOW,
        chain: 0,
        fence: 1
      },
      initialReading: reading('claude', RESET + 5_000, 0)
    })
    await atDate.tickAt(RESET + 25_000)
    expect(atDate.sends()).toBe(1)

    const chainZero = createHarness({
      provider: 'claude',
      cut: { turnItemId: 'c0-1', resetsAt: RESET, turnEndedAt: NOW, chain: 0, fence: 1 },
      initialReading: reading('claude', NOW + 10_000, 0)
    })
    await chainZero.tickAt(NOW + 30_000)
    await chainZero.tickAt(NOW + 45_000, {
      cut: { turnItemId: 'c0-2', resetsAt: RESET, turnEndedAt: NOW + 40_000, chain: 0, fence: 1 }
    })

    expect(await flushEarlyEvents()).toEqual([
      { provider: 'codex', named: true, result: 'sent', sample_rate: undefined },
      { provider: 'claude', named: false, result: 'sent', sample_rate: undefined }
    ])
  })

  it('sends nothing when telemetry is turned off', async () => {
    initTelemetry(makeStore(false), () => {})
    const chat = createHarness({
      provider: 'claude',
      cut: { turnItemId: 'turn-off', resetsAt: RESET, turnEndedAt: NOW, chain: 0, fence: 1 },
      initialReading: reading('claude', NOW + 10_000, 0)
    })

    await chat.tickAt(NOW + 30_000)
    expect(chat.sends()).toBe(1)
    expect(await flushEarlyEvents()).toEqual([])
  })
})
