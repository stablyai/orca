import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { appOpenedSchema } from '../../shared/telemetry/schemas/telemetry-app-event-schemas'
import {
  AUTOMATIC_ACCOUNT_SWITCH_CONTINUED_RESULTS,
  AUTOMATIC_ACCOUNT_SWITCH_FAILURE_CLASSES,
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  AUTOMATIC_ACCOUNT_SWITCH_RECOVER_MS_BUCKETS,
  AUTOMATIC_ACCOUNT_SWITCH_SKIP_REASONS,
  automaticAccountSwitchAttemptSchema,
  automaticAccountSwitchContinuedSchema,
  automaticAccountSwitchLimitReachedSchema,
  automaticAccountSwitchingSettingChangedSchema
} from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { Store } from '../persistence/loading-store/store'
import type { UsageLimitSweepDeps } from '../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import type { HostUsageLimitCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { validate } from './validator'
import {
  bucketAutomaticSwitchRecoverMs,
  clampAutomaticSwitchHop
} from './automatic-account-switch-telemetry'

type CapturedMessage = {
  distinctId: string
  event: string
  properties: Record<string, unknown>
}

const fakeInstances: FakePostHog[] = []

class FakePostHog {
  optedOut = false
  captured: CapturedMessage[] = []

  constructor() {
    fakeInstances.push(this)
  }

  optOut(): Promise<void> {
    this.optedOut = true
    return Promise.resolve()
  }

  optIn(): Promise<void> {
    this.optedOut = false
    return Promise.resolve()
  }

  capture(message: CapturedMessage): void {
    this.captured.push(message)
  }

  on(): () => void {
    return () => {}
  }

  flush(): Promise<void> {
    return Promise.resolve()
  }

  shutdown(): Promise<void> {
    return Promise.resolve()
  }
}

vi.mock('posthog-node', () => ({
  PostHog: FakePostHog
}))

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', isPackaged: () => false }),
  hasAppEnvironment: () => true
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: vi.fn() })
}))

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn(async () => {}) })
}))

function makeStore(options: { optedIn: boolean; automaticAccountSwitching: boolean }): Store {
  const settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    automaticAccountSwitching: options.automaticAccountSwitching,
    telemetry: {
      optedIn: options.optedIn,
      installId: '11111111-1111-4111-8111-111111111111',
      existedBeforeTelemetryRelease: false
    }
  }
  const stub = {
    getActivityBarPosition: () => 'side',
    getSettings: () => settings,
    updateSettings: vi.fn(),
    getRepos: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the Store methods called by initTelemetry and track.
  return stub as unknown as Store
}

describe('automatic account switch telemetry schemas', () => {
  it('accepts valid closed-enum attempt and continued payloads', () => {
    for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
      expect(
        automaticAccountSwitchAttemptSchema.safeParse({
          provider,
          surface: 'chat',
          outcome: 'moved',
          onward: false,
          hop: 0,
          runtime: 'local'
        }).success
      ).toBe(true)
    }

    for (const skip_reason of AUTOMATIC_ACCOUNT_SWITCH_SKIP_REASONS) {
      expect(
        automaticAccountSwitchAttemptSchema.safeParse({
          provider: 'claude',
          surface: 'terminal',
          outcome: 'skipped',
          skip_reason,
          reason: skip_reason,
          onward: true,
          hop: 2,
          runtime: 'local'
        }).success
      ).toBe(true)
    }

    for (const failure_class of AUTOMATIC_ACCOUNT_SWITCH_FAILURE_CLASSES) {
      expect(
        automaticAccountSwitchAttemptSchema.safeParse({
          provider: 'codex',
          surface: 'chat',
          launch_source: 'orchestration',
          outcome: 'failed',
          failure_class,
          reason: 'switch_failed',
          previous: 'timeout',
          onward: false,
          hop: 0,
          runtime: 'remote'
        }).success
      ).toBe(true)
    }

    for (const result of AUTOMATIC_ACCOUNT_SWITCH_CONTINUED_RESULTS) {
      const needsRecover = result === 'turn_started' || result === 'turn_completed'
      const extra = result === 'not_continued' ? { reason: 'person_or_newer_work' } : {}
      const base = { provider: 'antigravity', surface: 'chat', hop: 1, result, ...extra }
      if (needsRecover) {
        for (const recover_ms_bucket of AUTOMATIC_ACCOUNT_SWITCH_RECOVER_MS_BUCKETS) {
          expect(
            automaticAccountSwitchContinuedSchema.safeParse({ ...base, recover_ms_bucket }).success
          ).toBe(true)
        }
      } else {
        expect(automaticAccountSwitchContinuedSchema.safeParse(base).success).toBe(true)
        expect(
          automaticAccountSwitchContinuedSchema.safeParse({ ...base, recover_ms_bucket: '<10s' })
            .success
        ).toBe(false)
      }
    }

    expect(
      automaticAccountSwitchContinuedSchema.safeParse({
        provider: 'claude',
        surface: 'terminal',
        hop: 0,
        result: 'not_continued',
        reason: 'continue_failed'
      }).success
    ).toBe(true)

    expect(appOpenedSchema.safeParse({ automatic_account_switching: true }).success).toBe(true)
  })

  it('rejects extra keys to keep account and session PII off the wire', () => {
    const forbiddenExtras = [
      { movedTo: 'Fake Work Account' },
      { movedFrom: 'Fake Personal Account' },
      { label: 'Fake Label' },
      { email: 'fake@example.com' },
      { accountId: 'acct-fake-1' },
      { sessionId: 'sess-fake-1' },
      { threadId: 'thread-fake-1' },
      { path: '/Users/fake/.claude' },
      { promptText: 'continue working' },
      { errorMessage: 'rate limit exceeded' }
    ]

    for (const extra of forbiddenExtras) {
      expect(
        automaticAccountSwitchAttemptSchema.safeParse({
          provider: 'claude',
          surface: 'chat',
          outcome: 'moved',
          onward: false,
          hop: 0,
          runtime: 'local',
          ...extra
        }).success
      ).toBe(false)

      expect(
        automaticAccountSwitchContinuedSchema.safeParse({
          provider: 'claude',
          surface: 'chat',
          hop: 0,
          result: 'turn_started',
          recover_ms_bucket: '<10s',
          ...extra
        }).success
      ).toBe(false)

      expect(
        appOpenedSchema.safeParse({
          automatic_account_switching: true,
          ...extra
        }).success
      ).toBe(false)
    }
  })

  it('enforces conditional fields and hop bounds', () => {
    // skipped requires skip_reason
    expect(
      automaticAccountSwitchAttemptSchema.safeParse({
        provider: 'claude',
        surface: 'chat',
        outcome: 'skipped',
        onward: false,
        hop: 0,
        runtime: 'local'
      }).success
    ).toBe(false)

    // moved rejects skip_reason and failure_class
    expect(
      automaticAccountSwitchAttemptSchema.safeParse({
        provider: 'claude',
        surface: 'chat',
        outcome: 'moved',
        skip_reason: 'all-paused',
        onward: false,
        hop: 0,
        runtime: 'local'
      }).success
    ).toBe(false)

    expect(
      automaticAccountSwitchAttemptSchema.safeParse({
        provider: 'claude',
        surface: 'chat',
        outcome: 'moved',
        failure_class: 'threw',
        onward: false,
        hop: 0,
        runtime: 'local'
      }).success
    ).toBe(false)

    // failed requires failure_class
    expect(
      automaticAccountSwitchAttemptSchema.safeParse({
        provider: 'codex',
        surface: 'terminal',
        outcome: 'failed',
        onward: false,
        hop: 0,
        runtime: 'local'
      }).success
    ).toBe(false)

    // turn_started requires recover_ms_bucket
    expect(
      automaticAccountSwitchContinuedSchema.safeParse({
        provider: 'codex',
        surface: 'chat',
        hop: 0,
        result: 'turn_started'
      }).success
    ).toBe(false)

    // hop bounds 0..5 integer
    expect(
      automaticAccountSwitchAttemptSchema.safeParse({
        provider: 'claude',
        surface: 'chat',
        outcome: 'moved',
        onward: true,
        hop: 6,
        runtime: 'local'
      }).success
    ).toBe(false)

    expect(
      automaticAccountSwitchContinuedSchema.safeParse({
        provider: 'claude',
        surface: 'chat',
        hop: -1,
        result: 'not_continued'
      }).success
    ).toBe(false)

    // moved rejects reason, skip_reason, and failure_class; non-moved and not_continued require reason
    expect(
      automaticAccountSwitchAttemptSchema.safeParse({
        provider: 'claude',
        surface: 'chat',
        outcome: 'moved',
        reason: 'timeout',
        onward: false,
        hop: 0,
        runtime: 'local'
      }).success
    ).toBe(false)

    expect(
      automaticAccountSwitchContinuedSchema.safeParse({
        provider: 'claude',
        surface: 'chat',
        hop: 0,
        result: 'not_continued'
      }).success
    ).toBe(false)

    // validator registry includes both events
    expect(
      validate('automatic_account_switch_attempt', {
        provider: 'antigravity',
        surface: 'chat',
        outcome: 'superseded',
        reason: 'person_or_newer_work',
        onward: false,
        hop: 0,
        runtime: 'local'
      }).ok
    ).toBe(true)
    expect(
      validate('automatic_account_switch_continued', {
        provider: 'antigravity',
        surface: 'chat',
        hop: 0,
        result: 'turn_started',
        recover_ms_bucket: '10-60s'
      }).ok
    ).toBe(true)
  })

  it('buckets recovery durations and clamps hop counts', () => {
    expect(bucketAutomaticSwitchRecoverMs(-500)).toBe('<10s')
    expect(bucketAutomaticSwitchRecoverMs(Number.NaN)).toBe('<10s')
    expect(bucketAutomaticSwitchRecoverMs(9_999)).toBe('<10s')
    expect(bucketAutomaticSwitchRecoverMs(10_000)).toBe('10-60s')
    expect(bucketAutomaticSwitchRecoverMs(59_999)).toBe('10-60s')
    expect(bucketAutomaticSwitchRecoverMs(60_000)).toBe('1-5m')
    expect(bucketAutomaticSwitchRecoverMs(299_999)).toBe('1-5m')
    expect(bucketAutomaticSwitchRecoverMs(300_000)).toBe('5-30m')
    expect(bucketAutomaticSwitchRecoverMs(1_799_999)).toBe('5-30m')
    expect(bucketAutomaticSwitchRecoverMs(1_800_000)).toBe('>30m')

    expect(clampAutomaticSwitchHop(undefined)).toBe(0)
    expect(clampAutomaticSwitchHop(-2)).toBe(0)
    expect(clampAutomaticSwitchHop(3.9)).toBe(3)
    expect(clampAutomaticSwitchHop(99)).toBe(5)
  })
})

describe('automatic account switch telemetry end-to-end client behavior', () => {
  const CLEAR_ENV_VARS = [
    'ORCA_TELEMETRY_DISABLED',
    'DO_NOT_TRACK',
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION'
  ] as const

  beforeEach(() => {
    vi.resetModules()
    fakeInstances.length = 0
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    for (const envVar of CLEAR_ENV_VARS) {
      vi.stubEnv(envVar, '')
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('emits app_opened flag and strips display names from moved, skipped, and continued events', async () => {
    const client = await import('./client')
    const helper = await import('./automatic-account-switch-telemetry')

    let runStart: (() => void) | undefined
    client.initTelemetry(makeStore({ optedIn: true, automaticAccountSwitching: true }), (cb) => {
      runStart = cb
      return () => {}
    })
    runStart?.()
    await vi.waitFor(() => {
      expect(fakeInstances).toHaveLength(1)
    })

    client.trackAppOpenedOnce()

    const fakeCut = {
      id: 'session-secret-123',
      cut: { chain: 0 as const, turnItemId: 'turn-secret-9', turnEndedAt: 1_000 },
      home: { variable: 'CLAUDE_CONFIG_DIR', path: '/Users/secret-person/.claude-work' }
    }

    // Moved switch with display names that must never leak.
    helper.trackAutomaticAccountSwitchAttemptResult({
      provider: 'claude',
      surface: 'chat',
      result: {
        ...fakeCut,
        movedFrom: 'alice.secret@example.com',
        movedTo: 'bob.secret@example.com',
        hop: 1
      },
      onwardFallback: false,
      runtime: 'local'
    })

    // Skipped switch with onwardFrom display name that must never leak.
    helper.trackAutomaticAccountSwitchAttemptResult({
      provider: 'antigravity',
      surface: 'terminal',
      result: {
        reasons: [
          {
            cut: fakeCut,
            reason: 'all-cooling-down',
            onwardFrom: 'carol.secret@example.com',
            hop: 2
          }
        ]
      },
      onwardFallback: false,
      runtime: 'local'
    })

    // Continued turn after moved switch.
    helper.trackAutomaticAccountSwitchContinued({
      provider: 'claude',
      surface: 'chat',
      hop: 1,
      result: 'turn_started',
      recoverMs: 14_500
    })

    // Unknown provider is silently ignored.
    helper.trackAutomaticAccountSwitchAttemptResult({
      provider: 'unknown-provider',
      surface: 'chat',
      result: undefined,
      onwardFallback: false,
      runtime: 'local'
    })

    const captured = fakeInstances[0]?.captured ?? []
    const serialized = JSON.stringify(captured)
    for (const secret of [
      'alice.secret@example.com',
      'bob.secret@example.com',
      'carol.secret@example.com',
      'session-secret-123',
      'turn-secret-9',
      'secret-person',
      'movedTo',
      'movedFrom',
      'onwardFrom'
    ]) {
      expect(serialized).not.toContain(secret)
    }

    const appOpened = captured.find((m) => m.event === 'app_opened')
    expect(appOpened?.properties.automatic_account_switching).toBe(true)
    expect(appOpened?.properties.activity_bar_position).toBe('side')

    const attempts = captured.filter((m) => m.event === 'automatic_account_switch_attempt')
    expect(attempts).toHaveLength(2)
    expect(attempts[0]?.properties).toMatchObject({
      provider: 'claude',
      surface: 'chat',
      outcome: 'moved',
      onward: true,
      hop: 1,
      runtime: 'local'
    })
    expect(attempts[1]?.properties).toMatchObject({
      provider: 'antigravity',
      surface: 'terminal',
      outcome: 'skipped',
      skip_reason: 'all-cooling-down',
      reason: 'all-cooling-down',
      onward: true,
      hop: 2,
      runtime: 'local'
    })

    const continued = captured.filter((m) => m.event === 'automatic_account_switch_continued')
    expect(continued).toHaveLength(1)
    expect(continued[0]?.properties).toMatchObject({
      provider: 'claude',
      surface: 'chat',
      hop: 1,
      result: 'turn_started',
      recover_ms_bucket: '10-60s'
    })

    await client.shutdownTelemetry()
  })

  it('respects telemetry opt-out and emits nothing', async () => {
    const client = await import('./client')
    const helper = await import('./automatic-account-switch-telemetry')

    let runStart: (() => void) | undefined
    client.initTelemetry(makeStore({ optedIn: false, automaticAccountSwitching: false }), (cb) => {
      runStart = cb
      return () => {}
    })
    runStart?.()
    await vi.waitFor(() => {
      expect(fakeInstances).toHaveLength(1)
    })

    client.trackAppOpenedOnce()
    helper.trackAutomaticAccountSwitchAttemptResult({
      provider: 'codex',
      surface: 'chat',
      result: undefined,
      failed: true,
      onwardFallback: false,
      runtime: 'local'
    })
    helper.trackAutomaticAccountSwitchContinued({
      provider: 'codex',
      surface: 'chat',
      hop: 0,
      result: 'not_continued',
      reason: 'person_or_newer_work'
    })
    const { AutomaticSwitchLimitReachedDeduper, nonMoveAttemptProps } =
      await import('./automatic-account-switch-limit-telemetry')
    const d = new AutomaticSwitchLimitReachedDeduper()
    d.emitOnce('chat:opt:1', {
      provider: 'codex',
      surface: 'chat',
      runtime: 'local',
      automaticSwitchingEnabled: true
    })
    d.recordAttempt(
      'chat:opt:1',
      nonMoveAttemptProps('codex', 'chat', 'timeout', false, 0, 'local')
    )

    const captured = fakeInstances.flatMap((instance) => instance.captured)
    expect(captured).toHaveLength(0)

    await client.shutdownTelemetry()
  })

  it('emits automatic_account_switch_limit_reached only when enabled, and dedupes attempts across 300 passes', async () => {
    const client = await import('./client')
    const { TerminalUsageLimit } = await import('../runtime/terminal/recovery/terminal-usage-limit')
    const { StructuredAgentSessionUsageLimitContinue } =
      await import('../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue')

    expect(
      automaticAccountSwitchLimitReachedSchema.safeParse({
        provider: 'claude',
        surface: 'chat',
        runtime: 'local',
        automatic_switching_enabled: true,
        email: 'leak@example.com'
      }).success
    ).toBe(false)

    let runStart: (() => void) | undefined
    client.initTelemetry(makeStore({ optedIn: true, automaticAccountSwitching: true }), (cb) => {
      runStart = cb
      return () => {}
    })
    runStart?.()
    await vi.waitFor(() => {
      expect(fakeInstances).toHaveLength(1)
    })

    const NOW = 1_700_000_000_000
    const rows = new Map<string, AgentStatusIpcPayload>()
    let switchingEnabled = false
    const adapters = vi.fn(() => new Map())
    const terminalLimit = new TerminalUsageLimit({
      isSwitchingEnabled: () => switchingEnabled,
      adapters,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: paneMover is unused in disabled/remote/no-adapter limit observation.
      paneMover: () => ({ clearHolderSnapshots: vi.fn() }) as never,
      hostLaunchHome: async () => null,
      readHookRow: (paneKey) => rows.get(paneKey) ?? null,
      phaseOf: () => 'done',
      readCooldowns: () => undefined,
      now: () => NOW
    })

    const codexLimitRow: AgentStatusIpcPayload = {
      connectionId: 'conn-1',
      receivedAt: NOW,
      paneKey: 'pane-codex-1',
      agentType: 'codex',
      state: 'done',
      prompt: '',
      stateStartedAt: NOW - 1_000,
      mainAgent: {
        state: 'done',
        stateStartedAt: NOW - 1_000,
        outcome: 'failure',
        failure: {
          error: 'usage_limit_exceeded',
          resetsAt: Math.floor((NOW + 60_000) / 1000)
        }
      }
    }
    rows.set('pane-codex-1', codexLimitRow)
    const localTurnEnd = (paneKey: string, sshHostId: ExecutionHostId | null = null) => ({
      kind: 'moved' as const,
      paneKey,
      from: 'working' as const,
      to: 'done' as const,
      at: NOW,
      transition: null,
      workspace: { worktreeId: 'wt-1', sshHostId }
    })

    // Disabled local terminal: emits once, dedupes repeat observation, never builds switch runtime.
    terminalLimit.observe(localTurnEnd('pane-codex-1'))
    terminalLimit.observe(localTurnEnd('pane-codex-1'))
    expect(adapters).not.toHaveBeenCalled()

    // Pre-restart restored terminal does not double-count across restarts.
    rows.set('pane-restored-old', {
      ...codexLimitRow,
      paneKey: 'pane-restored-old',
      stateStartedAt: NOW - 5_000,
      mainAgent: { ...codexLimitRow.mainAgent!, stateStartedAt: NOW - 5_000 }
    })
    terminalLimit.observe({
      kind: 'seeded',
      paneKey: 'pane-restored-old',
      phase: 'done',
      at: NOW,
      workspace: { worktreeId: 'wt-1', sshHostId: null }
    })

    // Enabled remote terminal: emits once for remote runtime.
    switchingEnabled = true
    rows.set('pane-agy-remote', {
      connectionId: 'conn-2',
      receivedAt: NOW,
      paneKey: 'pane-agy-remote',
      agentType: 'antigravity',
      state: 'done',
      prompt: '',
      stateStartedAt: NOW - 500,
      mainAgent: {
        state: 'done',
        stateStartedAt: NOW - 500,
        outcome: 'failure',
        failure: {
          error: 'unknown',
          message: 'Model quota limit reached. Quota will reset after 1h 0m.'
        }
      }
    })
    const remoteHostId = toSshExecutionHostId('ssh-box')
    terminalLimit.observe(localTurnEnd('pane-agy-remote', remoteHostId))
    terminalLimit.observe(localTurnEnd('pane-agy-remote', remoteHostId))

    // Chat: disabled local claude cut and enabled remote codex cut each emit once across readState + tick.
    let chatSwitchingOn = false
    const makeChatController = (
      hostId: string,
      sessionId: string,
      provider: 'claude' | 'codex',
      cut: HostUsageLimitCut
    ) => {
      const hostStub = {
        store: {
          hostId,
          getRecord: (id: string) =>
            id === sessionId
              ? {
                  provider,
                  location: { executionHostId: hostId, workspaceId: 'ws-1', wslDistro: null }
                }
              : null,
          listVisibleSessionIds: () => [sessionId],
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: (id: string) => id === sessionId,
          isSessionInBackground: () => false
        },
        usageLimitAutoContinue: {
          isEnabled: () => false,
          isAutomaticAccountSwitchingOn: () => chatSwitchingOn,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {}
        },
        logger: { warn: vi.fn() }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session entry for map membership check in limit_reached test.
      const stubSession = {} as never
      const deps: UsageLimitSweepDeps = {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host stub implementing only the methods read during limit_reached observation.
        host: hostStub as unknown as UsageLimitSweepDeps['host'],
        sessions: new Map([[sessionId, stubSession]]),
        readLoadedCut: async () => cut,
        readSavedCut: async () => cut,
        readUsageLimitCandidates: async () => [sessionId],
        readMigratedSavedCut: async () => ({ kind: 'read', cut }),
        serialize: async (_id, run) => run(),
        agentHasOpenWork: async () => false,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: send is never invoked when auto-continue is disabled in this test.
        send: async () => ({ ok: false, refusal: { reason: 'busy' } }) as never,
        publish: vi.fn(),
        now: () => NOW
      }
      return new StructuredAgentSessionUsageLimitContinue(deps)
    }

    // Pre-restart chat cut (even with missing resetsAt) does not emit; fresh cut with past resetsAt does.
    const staleCut: HostUsageLimitCut = {
      turnItemId: 'turn-stale-1',
      turnEndedAt: NOW - 1_000,
      chain: 0
    }
    const localCut: HostUsageLimitCut = {
      turnItemId: 'turn-local-1',
      turnEndedAt: NOW,
      resetsAt: NOW - 100,
      chain: 0
    }
    const localChat = makeChatController(LOCAL_EXECUTION_HOST_ID, 'sess-1', 'claude', localCut)
    localChat.readState('sess-1', staleCut)
    localChat.readState('sess-1', localCut)
    await localChat.tick()
    localChat.dispose()

    chatSwitchingOn = true
    const remoteCut: HostUsageLimitCut = {
      turnItemId: 'turn-remote-1',
      turnEndedAt: NOW,
      resetsAt: NOW + 60_000,
      chain: 0
    }
    const remoteChat = makeChatController('ssh:box', 'sess-2', 'codex', remoteCut)
    remoteChat.readState('sess-2', remoteCut)
    await remoteChat.tick()
    remoteChat.dispose()

    const captured = (fakeInstances[0]?.captured ?? []).filter(
      (m) => m.event === 'automatic_account_switch_limit_reached'
    )
    expect(captured.map((m) => m.properties)).toEqual([
      expect.objectContaining({
        provider: 'antigravity',
        surface: 'terminal',
        runtime: 'remote',
        automatic_switching_enabled: true
      }),
      expect.objectContaining({
        provider: 'codex',
        surface: 'chat',
        runtime: 'remote',
        automatic_switching_enabled: true
      })
    ])

    const { AutomaticSwitchLimitReachedDeduper, nonMoveAttemptProps } =
      await import('./automatic-account-switch-limit-telemetry')
    const d = new AutomaticSwitchLimitReachedDeduper()
    const base = { surface: 'chat' as const, runtime: 'local' as const }
    d.emitOnce('k1', { provider: 'codex', ...base, automaticSwitchingEnabled: true })
    for (let i = 0; i < 300; i++) {
      d.recordAttempt('k1', nonMoveAttemptProps('codex', 'chat', 'timeout', false, 0, 'local'))
    }
    d.recordAttempt('k1', { provider: 'codex', outcome: 'moved', onward: false, hop: 0, ...base })
    d.emitOnce('k2', { provider: 'claude', ...base, automaticSwitchingEnabled: false })
    const n = fakeInstances[0]!.captured.length
    d.recordAttempt(
      'k2',
      nonMoveAttemptProps(
        'claude',
        'chat',
        'no-other-account',
        false,
        0,
        'local',
        'no-other-account'
      )
    )
    expect(fakeInstances[0]!.captured.slice(n).map((m) => [m.event, m.properties.reason])).toEqual([
      ['automatic_account_switch_limit_reached', undefined],
      ['automatic_account_switch_attempt', 'no-other-account']
    ])
    const s1 = fakeInstances[0]!.captured.filter(
      (m) => m.event === 'automatic_account_switch_attempt' && m.properties.provider === 'codex'
    )
    expect(
      s1.map((m) => [m.properties.outcome, m.properties.reason, m.properties.previous])
    ).toEqual([
      ['failed', 'timeout', undefined],
      ['moved', undefined, 'timeout']
    ])

    await client.shutdownTelemetry()
  })

  it('emits automatic_account_switching_setting_changed only when the setting changes', async () => {
    const client = await import('./client')
    const { applySettingsUpdateSideEffects } =
      await import('../ipc/settings/settings-update-side-effects')

    expect(
      automaticAccountSwitchingSettingChangedSchema.safeParse({
        enabled: true,
        source: 'unknown'
      }).success
    ).toBe(false)

    let runStart: (() => void) | undefined
    const store = makeStore({ optedIn: true, automaticAccountSwitching: false })
    client.initTelemetry(store, (cb) => {
      runStart = cb
      return () => {}
    })
    runStart?.()
    await vi.waitFor(() => {
      expect(fakeInstances).toHaveLength(1)
    })

    const base = getDefaultSettings('/home')
    const enabledSettings = { ...base, automaticAccountSwitching: true }
    const disabledSettings = { ...base, automaticAccountSwitching: false }

    // Toggle off -> on emits once.
    await applySettingsUpdateSideEffects({
      store,
      sanitizedArgs: { automaticAccountSwitching: true },
      before: base,
      result: enabledSettings
    })
    // No-op save (true -> true) emits nothing.
    await applySettingsUpdateSideEffects({
      store,
      sanitizedArgs: { automaticAccountSwitching: true },
      before: enabledSettings,
      result: enabledSettings
    })
    // Toggle on -> off emits once.
    await applySettingsUpdateSideEffects({
      store,
      sanitizedArgs: { automaticAccountSwitching: false },
      before: enabledSettings,
      result: disabledSettings
    })

    const captured = (fakeInstances[0]?.captured ?? []).filter(
      (m) => m.event === 'automatic_account_switching_setting_changed'
    )
    expect(captured.map((m) => m.properties)).toEqual([
      expect.objectContaining({ enabled: true, source: 'settings' }),
      expect.objectContaining({ enabled: false, source: 'settings' })
    ])

    await client.shutdownTelemetry()
  })
})
