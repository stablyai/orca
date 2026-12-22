import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  CLAIM_LEGACY_JOURNAL_RETIREMENT,
  LEGACY_JOURNAL_DELETE_DIAGNOSTICS_CAPABILITY,
  LEGACY_JOURNAL_HOST_VERSION_CAPABILITY,
  LEGACY_JOURNAL_RETIREMENT_AVAILABLE,
  LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY
} from '../../../shared/remote-runtime/protocol/legacy-journal-retirement-relay'
import { legacyJournalRetirementSchema } from '../../../shared/telemetry/schemas/telemetry-legacy-journal-retirement-schema'
import { observeRemoteLegacyJournalRetirement } from '../../ipc/runtime-environments/subscriptions/remote-legacy-journal-retirement'
import { decodeRuntimeEnvironmentSubscriptionEvents } from '../../ipc/runtime-environments/subscriptions/runtime-environment-subscription-events'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { CLIENT_EVENT_METHODS } from '../../runtime/rpc/methods/client-events/client-events'
import { consumeBurstToken } from '../../telemetry/burst-cap'
import {
  initTelemetry,
  persistBannerAcknowledgeWithoutEmitting,
  setOptIn,
  shutdownTelemetry
} from '../../telemetry/client'
import { LegacyJournalRetirementReporter } from './journal-legacy-retirement-outcome'
import { installLegacyJournalRetirementReporting } from './journal-legacy-retirement-reporting'
import {
  getLegacyJournalRetirementRelay,
  installLegacyJournalRetirementRelay
} from './journal-legacy-retirement-relay'

const capture = vi.hoisted(() => {
  vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
  vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'test-only')
  return vi.fn<(event: { event: string; properties: Record<string, unknown> }) => void>()
})

vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture = capture
    on = () => () => {}
    optIn = () => {
      this.optedOut = false
    }
    optOut = () => {
      this.optedOut = true
    }
    shutdown = async () => {}
  }
}))

function initTestTelemetry(optedIn: boolean) {
  for (const variable of [
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION',
    'ORCA_TELEMETRY_DISABLED',
    'DO_NOT_TRACK'
  ]) {
    vi.stubEnv(variable, '')
  }
  setAppEnvironment({
    getVersion: () => '1.2.3',
    getPath: () => '',
    getAppPath: () => '',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const settings = {
    telemetry: {
      installId: 'f7e1e00c-de2a-40b7-9c0f-0116fbf142ee',
      existedBeforeTelemetryRelease: true,
      optedIn
    }
  }
  const store = {
    getActivityBarPosition: () => 'top',
    getSettings: () => settings,
    updateSettings: (changes: Partial<typeof settings>) => Object.assign(settings, changes)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub covers settings access and the launch-time activity bar position read.
  initTelemetry(store as unknown as Store, (start) => start())
  return settings
}

it('relays a headless outcome through paired client events only with consent, once across desktops and restarts', async () => {
  const settings = initTestTelemetry(false)
  const subscriptions = new Map<string, () => void>()
  const runtime = {
    getRuntimeId: () => 'host',
    onClientEvent: () => () => {},
    registerSubscriptionCleanup: (id: string, cleanup: () => void) =>
      subscriptions.set(id, cleanup),
    getClientSettings: () => ({})
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client-events dispatcher uses only the runtime identity, settings and subscription callbacks here.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: CLIENT_EVENT_METHODS
  })
  const stops: (() => void)[] = []
  let claims = 0
  let declines = 0
  let available = 0
  let rejectBeforeSend = true
  function pairDesktop(deviceId: string) {
    const context = {
      clientKind: 'runtime' as const,
      connectionId: deviceId,
      pairedDeviceId: deviceId,
      clientCapabilities: [LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY]
    }
    const observer = observeRemoteLegacyJournalRetirement(
      async (_runtimeId, params) => {
        if (params.notAccepting) {
          declines++
        } else if (!params.result) {
          claims++
          if (rejectBeforeSend) {
            rejectBeforeSend = false
            settings.telemetry.optedIn = false
            throw new Error('Consent withdrawn during request preparation')
          }
        }
        const response = await dispatcher.dispatch(
          {
            id: 'claim',
            authToken: '',
            method: CLAIM_LEGACY_JOURNAL_RETIREMENT,
            params
          },
          context
        )
        if (!response.ok) {
          throw new Error(response.error.message)
        }
        return response.result
      },
      () => true
    )
    stops.push(observer.close)
    const decode = decodeRuntimeEnvironmentSubscriptionEvents(
      'runtime.clientEvents.subscribe',
      () => {},
      () => true,
      (runtimeId) => {
        available++
        observer.available(runtimeId)
      }
    )
    void dispatcher.dispatchStreaming(
      {
        id: 'subscribe',
        authToken: '',
        method: 'runtime.clientEvents.subscribe',
        params: {}
      },
      (wire) => decode({ type: 'response', response: JSON.parse(wire) }),
      context
    )
  }

  let stopRelay = installLegacyJournalRetirementRelay()
  let saved: string | null = null
  const writer = {
    maintain: vi.fn(async ({ value }: { value: string }) => {
      saved = value
      return true
    })
  }
  const retirementEvents = () =>
    capture.mock.calls
      .map(([event]) => event)
      .filter(({ event }) => event === 'legacy_journal_retirement')
  try {
    const reporter = new LegacyJournalRetirementReporter(writer, '1.2.3', () => false)
    await reporter.report({ outcome: 'absent' })
    pairDesktop('first')
    pairDesktop('second')
    await reporter.report({ outcome: 'absent' })
    expect(available).toBe(2)
    expect(claims).toBe(0)
    expect(declines).toBe(2)
    expect(retirementEvents()).toEqual([])
    expect(saved).toBeNull()

    await persistBannerAcknowledgeWithoutEmitting()
    await vi.waitFor(() => {
      expect(claims).toBe(1)
      expect(declines).toBe(3)
    })
    expect(retirementEvents()).toEqual([])
    expect(saved).toBeNull()

    await persistBannerAcknowledgeWithoutEmitting()
    await vi.waitFor(() => {
      expect(retirementEvents()).toHaveLength(1)
      expect(writer.maintain).toHaveBeenCalledTimes(1)
    })
    expect(retirementEvents()[0]?.properties).toMatchObject({
      outcome: 'absent',
      deletes: false,
      chats_bucket: 'unknown'
    })

    stopRelay()
    stopRelay = installLegacyJournalRetirementRelay()
    const restarted = new LegacyJournalRetirementReporter(writer, '1.2.3', () => false)
    restarted.saved(saved)
    await restarted.report({ outcome: 'absent' })
    pairDesktop('after-restart')
    expect(available).toBe(2)
    expect(retirementEvents()).toHaveLength(1)

    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    try {
      stopRelay()
      stopRelay = installLegacyJournalRetirementRelay()
      const leasedRelay = getLegacyJournalRetirementRelay()!
      const disconnect = leasedRelay.subscribe('vanished', () => {})
      const leased = new LegacyJournalRetirementReporter(writer, '1.2.4', () => false)
      await leased.report({ outcome: 'proving' })
      const abandoned = leasedRelay.claim('vanished', 'vanished')!
      disconnect()
      const before = claims
      pairDesktop('replacement')
      await vi.waitFor(() => expect(claims).toBeGreaterThan(before))
      clock.mockReturnValue(599_999)
      await leased.resendUnsent()
      expect(leasedRelay.claim('replacement', 'replacement')).toBeNull()
      clock.mockReturnValue(600_000)
      await leased.resendUnsent()
      await vi.waitFor(() => {
        expect(retirementEvents()).toHaveLength(2)
        expect(writer.maintain).toHaveBeenCalledTimes(2)
      })
      await leasedRelay.settle('vanished', { receipt: abandoned.receipt, accepted: true })
      expect(writer.maintain).toHaveBeenCalledTimes(2)
    } finally {
      clock.mockRestore()
    }
  } finally {
    for (const stop of stops) {
      stop()
    }
    for (const cleanup of subscriptions.values()) {
      cleanup()
    }
    stopRelay()
    await shutdownTelemetry()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})

it('retains a lost reply for the claiming desktop and retries a failed write after acceptance', async () => {
  const stop = installLegacyJournalRetirementRelay()
  const relay = getLegacyJournalRetirementRelay()!
  let saved: string | undefined
  const writer = {
    maintain: vi
      .fn(async ({ value }: { value: string }) => {
        saved = value
        return true
      })
      .mockRejectedValueOnce(new Error('temporary storage failure'))
  }
  const reporter = new LegacyJournalRetirementReporter(writer, '1.2.3', () => false)
  try {
    await reporter.report({ outcome: 'proving' })
    const disconnect = relay.subscribe('desktop-one', () => {})
    relay.backOff('desktop-one')
    const replacementNotice = vi.fn()
    const closeReplacement = relay.subscribe('desktop-one', replacementNotice)
    disconnect()
    expect(replacementNotice).toHaveBeenCalledTimes(1)
    const lostReply = relay.claim('desktop-one', 'desktop-one')!
    closeReplacement()
    expect(lostReply.event.outcome).toBe('proving')
    expect(writer.maintain).not.toHaveBeenCalled()
    await reporter.report({ outcome: 'absent' })
    expect(relay.claim('desktop-two', 'desktop-two')).toBeNull()
    expect(relay.claim('desktop-one', 'desktop-one')).toEqual(lostReply)

    await reporter.report({ outcome: 'proving' })
    relay.settle('desktop-two', { receipt: lostReply.receipt, accepted: true })
    expect(writer.maintain).not.toHaveBeenCalled()
    relay.settle('desktop-one', { receipt: lostReply.receipt, accepted: false })
    const reoffered = relay.claim('desktop-two', 'desktop-two')!
    expect(reoffered.event.outcome).toBe('proving')
    expect(reoffered.receipt).not.toBe(lostReply.receipt)
    await reporter.report({ outcome: 'absent' })
    await relay.settle('desktop-two', { receipt: reoffered.receipt, accepted: true })
    expect(writer.maintain).toHaveBeenCalledTimes(1)
    expect(saved).toBeUndefined()
    expect(relay.claim('desktop-one', 'desktop-one')).toBeNull()

    await reporter.report({ outcome: 'proving' })
    await vi.waitFor(() => expect(saved).toContain('proving'))
    expect(relay.claim('desktop-two', 'desktop-two')).toBeNull()
    expect(writer.maintain).toHaveBeenCalledTimes(2)
  } finally {
    stop()
  }
})

it.each([true, false])(
  'relays a delete failure to a desktop with diagnostics support=%s',
  async (supportsDiagnostics) => {
    const stop = installLegacyJournalRetirementRelay()
    try {
      const dispatcher = new RpcDispatcher({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim uses only the runtime identity.
        runtime: { getRuntimeId: () => 'host' } as unknown as OrcaRuntimeService,
        methods: CLIENT_EVENT_METHODS
      })
      const reporter = new LegacyJournalRetirementReporter(
        { maintain: async () => true },
        '1.2.3',
        () => true
      )
      await reporter.report({
        outcome: 'delete_failed',
        delete_step: 'unlink',
        delete_errno: 'EBUSY'
      })
      const response = await dispatcher.dispatch(
        {
          id: 'claim',
          authToken: '',
          method: CLAIM_LEGACY_JOURNAL_RETIREMENT,
          params: { consumer: 'f7e1e00c-de2a-40b7-9c0f-0116fbf142ee' }
        },
        {
          clientKind: 'runtime',
          connectionId: 'desktop',
          pairedDeviceId: 'desktop',
          clientCapabilities: supportsDiagnostics
            ? [
                LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY,
                LEGACY_JOURNAL_DELETE_DIAGNOSTICS_CAPABILITY
              ]
            : [LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY]
        }
      )
      const { event } = z.object({ event: z.unknown() }).parse(response.ok ? response.result : null)
      if (supportsDiagnostics) {
        expect(legacyJournalRetirementSchema.parse(event)).toMatchObject({
          delete_step: 'unlink',
          delete_errno: 'EBUSY'
        })
      } else {
        const olderSchema = legacyJournalRetirementSchema.omit({
          delete_step: true,
          delete_errno: true
        })
        expect(olderSchema.parse(event).outcome).toBe('delete_failed')
      }
    } finally {
      stop()
    }
  }
)

it('publishes one availability notice when a timed admission refusal expires', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
  const stop = installLegacyJournalRetirementRelay()
  const relay = getLegacyJournalRetirementRelay()!
  const notify = vi.fn()
  const disconnect = relay.subscribe('desktop', notify)
  try {
    const writer = { maintain: async () => true }
    const reporter = new LegacyJournalRetirementReporter(writer, '1.2.3', () => false)
    await reporter.report({ outcome: 'absent' })
    relay.backOff('desktop', 2_000)
    await reporter.report({ outcome: 'proving' })
    clock.mockReturnValue(2_099)
    await reporter.resendUnsent()
    expect(notify).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(2_100)
    await reporter.resendUnsent()
    await reporter.resendUnsent()
    expect(notify).toHaveBeenCalledTimes(2)
    expect(relay.claim('desktop', 'desktop')?.event.outcome).toBe('proving')
  } finally {
    disconnect()
    stop()
    clock.mockRestore()
  }
})

it.each([
  { name: 'captures after two lost timed refusals', failClaim: false, closeBeforeRecovery: false },
  { name: 'cancels a timed-refusal retry on close', failClaim: false, closeBeforeRecovery: true },
  {
    name: 'captures after an initial claim fails before delivery',
    failClaim: true,
    closeBeforeRecovery: false
  },
  { name: 'cancels a failed-claim retry on close', failClaim: true, closeBeforeRecovery: true }
])('$name', async ({ failClaim, closeBeforeRecovery }) => {
  initTestTelemetry(true)
  await setOptIn('settings', true)
  capture.mockClear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const stop = installLegacyJournalRetirementRelay()
  const relay = getLegacyJournalRetirementRelay()!
  const writer = { maintain: vi.fn(async () => true) }
  const reporter = new LegacyJournalRetirementReporter(writer, '1.2.3', () => false)
  let failedRefusals = 0
  let claims = 0
  const observer = observeRemoteLegacyJournalRetirement(
    async (_runtimeId, params) => {
      const owner = `desktop:${params.consumer}`
      if (params.result) {
        await relay.settle(owner, params.result)
        return null
      }
      if (typeof params.notAccepting === 'number') {
        failedRefusals++
        throw new Error('Timed refusal failed before reaching the host')
      }
      claims++
      if (failClaim && claims === 1) {
        throw new Error('Claim failed before reaching the host')
      }
      return relay.claim('desktop', owner)
    },
    () => true
  )
  const disconnect = relay.subscribe('desktop', () => observer.available('host'))
  try {
    if (!failClaim) {
      for (let i = 0; i < 30; i++) {
        expect(consumeBurstToken('legacy_journal_retirement')).toBe(true)
      }
    }
    await reporter.report({ outcome: 'absent' })
    expect(failedRefusals).toBe(failClaim ? 0 : 1)
    expect(claims).toBe(failClaim ? 1 : 0)
    expect(vi.getTimerCount()).toBe(1)

    if (!failClaim) {
      clock.mockReturnValue(2_000)
      expect(consumeBurstToken('legacy_journal_retirement')).toBe(true)
      await vi.advanceTimersToNextTimerAsync()
      expect(failedRefusals).toBe(2)
      expect(vi.getTimerCount()).toBe(1)
    }
    expect(capture).not.toHaveBeenCalled()

    if (closeBeforeRecovery) {
      observer.close()
      expect(vi.getTimerCount()).toBe(0)
    }
    for (let tick = 1; tick <= 60; tick++) {
      clock.mockReturnValue(tick * 60_000)
      await reporter.resendUnsent()
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(capture).toHaveBeenCalledTimes(closeBeforeRecovery ? 0 : 1)
    expect(writer.maintain).toHaveBeenCalledTimes(closeBeforeRecovery ? 0 : 1)
    expect(failedRefusals).toBe(failClaim ? 0 : 2)
    expect(claims).toBe(Number(failClaim) + Number(!closeBeforeRecovery))
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    observer.close()
    disconnect()
    stop()
    clock.mockRestore()
    vi.useRealTimers()
    await shutdownTelemetry()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})

it('does not offer legacy-journal retirement to a bot-share teammate desktop', async () => {
  const subscriptions = new Map<string, () => void>()
  const runtime = {
    getRuntimeId: () => 'host',
    onClientEvent: () => () => {},
    registerSubscriptionCleanup: (id: string, cleanup: () => void) =>
      subscriptions.set(id, cleanup),
    getClientSettings: () => ({}),
    readAgentWorkspaceSet: async () => null,
    bots: { list: () => [] }
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: client-events subscribe only reads runtime identity, settings, workspace set, bots list, and cleanup hooks here.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: CLIENT_EVENT_METHODS
  })
  const stopRelay = installLegacyJournalRetirementRelay()
  const teammateEvents: string[] = []
  const ownerEvents: string[] = []
  const collectType = (target: string[]) => (wire: string) => {
    const parsed: unknown = JSON.parse(wire)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'result' in parsed &&
      typeof parsed.result === 'object' &&
      parsed.result !== null &&
      'type' in parsed.result &&
      typeof parsed.result.type === 'string'
    ) {
      target.push(parsed.result.type)
    }
  }
  try {
    const reporter = new LegacyJournalRetirementReporter(
      { maintain: async () => true },
      '1.2.3',
      () => false
    )
    await reporter.report({ outcome: 'absent' })

    void dispatcher.dispatchStreaming(
      {
        id: 'teammate-sub',
        authToken: '',
        method: 'runtime.clientEvents.subscribe',
        params: {}
      },
      collectType(teammateEvents),
      {
        clientKind: 'runtime',
        connectionId: 'teammate-conn',
        pairedDeviceId: 'teammate-desk',
        clientCapabilities: [LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY],
        callerScope: {
          kind: 'bot-share',
          botId: 'bot-1',
          accountId: 'acct-mate',
          workspaceTier: true
        }
      }
    )
    void dispatcher.dispatchStreaming(
      {
        id: 'owner-sub',
        authToken: '',
        method: 'runtime.clientEvents.subscribe',
        params: {}
      },
      collectType(ownerEvents),
      {
        clientKind: 'runtime',
        connectionId: 'owner-conn',
        pairedDeviceId: 'owner-desk',
        clientCapabilities: [LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY]
      }
    )

    await vi.waitFor(() => {
      expect(teammateEvents).toContain('ready')
      expect(ownerEvents).toContain(LEGACY_JOURNAL_RETIREMENT_AVAILABLE)
    })
    await reporter.report({ outcome: 'absent' })
    expect(teammateEvents).not.toContain(LEGACY_JOURNAL_RETIREMENT_AVAILABLE)
  } finally {
    for (const cleanup of subscriptions.values()) {
      cleanup()
    }
    stopRelay()
  }
})

it('tags local outcomes as local and remote outcomes with remote runtime and host_app_version', async () => {
  initTestTelemetry(true)
  await setOptIn('settings', true)
  capture.mockClear()

  const retirementEvents = () =>
    capture.mock.calls
      .map(([event]) => event)
      .filter(({ event }) => event === 'legacy_journal_retirement')

  let stopRelay: (() => void) | undefined
  let stopObserver: (() => void) | undefined
  try {
    installLegacyJournalRetirementReporting()
    const localReporter = new LegacyJournalRetirementReporter(
      { maintain: async () => true },
      '1.2.3',
      () => false
    )
    await localReporter.report({ outcome: 'absent' })
    expect(retirementEvents()).toHaveLength(1)
    expect(retirementEvents()[0]?.properties).toMatchObject({
      outcome: 'absent',
      runtime: 'local'
    })
    expect(retirementEvents()[0]?.properties).not.toHaveProperty('host_app_version')

    stopRelay = installLegacyJournalRetirementRelay()
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim uses only the runtime identity.
      runtime: { getRuntimeId: () => 'host' } as unknown as OrcaRuntimeService,
      methods: CLIENT_EVENT_METHODS
    })
    const remoteReporter = new LegacyJournalRetirementReporter(
      { maintain: async () => true },
      '2.4.0',
      () => false
    )
    await remoteReporter.report({ outcome: 'proof_complete', completeness: 'complete' })

    const olderDesktop = await dispatcher.dispatch(
      {
        id: 'older-claim',
        authToken: '',
        method: CLAIM_LEGACY_JOURNAL_RETIREMENT,
        params: { consumer: 'f7e1e00c-de2a-40b7-9c0f-0116fbf142ee' }
      },
      {
        clientKind: 'runtime',
        connectionId: 'older-desktop',
        pairedDeviceId: 'older-desktop',
        clientCapabilities: [LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY]
      }
    )
    expect(olderDesktop.ok).toBe(true)
    expect(olderDesktop.ok ? olderDesktop.result : null).not.toHaveProperty('hostAppVersion')
    if (olderDesktop.ok && olderDesktop.result && typeof olderDesktop.result === 'object') {
      const receipt = z.object({ receipt: z.uuid() }).parse(olderDesktop.result).receipt
      await dispatcher.dispatch(
        {
          id: 'older-settle',
          authToken: '',
          method: CLAIM_LEGACY_JOURNAL_RETIREMENT,
          params: {
            consumer: 'f7e1e00c-de2a-40b7-9c0f-0116fbf142ee',
            result: { receipt, accepted: false }
          }
        },
        {
          clientKind: 'runtime',
          connectionId: 'older-desktop',
          pairedDeviceId: 'older-desktop',
          clientCapabilities: [LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY]
        }
      )
    }

    const observer = observeRemoteLegacyJournalRetirement(
      async (_runtimeId, params) => {
        const response = await dispatcher.dispatch(
          {
            id: 'new-claim',
            authToken: '',
            method: CLAIM_LEGACY_JOURNAL_RETIREMENT,
            params
          },
          {
            clientKind: 'runtime',
            connectionId: 'new-desktop',
            pairedDeviceId: 'new-desktop',
            clientCapabilities: [
              LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY,
              LEGACY_JOURNAL_HOST_VERSION_CAPABILITY
            ]
          }
        )
        if (!response.ok) {
          throw new Error(response.error.message)
        }
        return response.result
      },
      () => true
    )
    stopObserver = observer.close
    observer.available('host')
    await vi.waitFor(() => expect(retirementEvents()).toHaveLength(2))
    expect(retirementEvents()[1]?.properties).toMatchObject({
      outcome: 'proof_complete',
      runtime: 'remote',
      host_app_version: '2.4.0',
      app_version: '1.2.3'
    })

    // Older host (no hostAppVersion) still reports runtime: 'remote'; invalid version is rejected.
    const settled: { receipt: string; accepted: boolean }[] = []
    let claimStep = 0
    const compatObserver = observeRemoteLegacyJournalRetirement(
      async (_runtimeId, params) => {
        if (params.result) {
          settled.push(params.result)
          return null
        }
        claimStep++
        const baseEvent = {
          outcome: 'absent',
          reason: 'none',
          defer: 'none',
          artifact: 'unknown',
          error: 'none',
          deletes: false,
          inventory_revision: 1,
          completeness: 'unknown',
          resumed: false,
          chats_bucket: 'unknown',
          already_converted_bucket: 'unknown',
          newly_converted_bucket: 'unknown',
          deleted_here_bucket: 'unknown',
          drafts_bucket: 'unknown',
          originals_bucket: 'unknown',
          copies_bucket: 'unknown',
          source_bytes_bucket: 'unknown',
          active_ms_bucket: 'unknown',
          elapsed_ms_bucket: 'unknown'
        }
        if (claimStep === 1) {
          return {
            receipt: '11111111-1111-4111-8111-111111111111',
            event: baseEvent,
            hostAppVersion: ' 2.4.0 '
          }
        }
        return {
          receipt: '22222222-2222-4222-8222-222222222222',
          event: baseEvent
        }
      },
      () => true
    )
    try {
      compatObserver.available('older-host')
      await vi.waitFor(() => expect(settled).toHaveLength(1))
      expect(settled[0]).toEqual({
        receipt: '11111111-1111-4111-8111-111111111111',
        accepted: false
      })
      expect(retirementEvents()).toHaveLength(2)

      compatObserver.available('older-host')
      await vi.waitFor(() => expect(settled).toHaveLength(2))
      expect(settled[1]).toEqual({
        receipt: '22222222-2222-4222-8222-222222222222',
        accepted: true
      })
      expect(retirementEvents()).toHaveLength(3)
      expect(retirementEvents()[2]?.properties).toMatchObject({
        outcome: 'absent',
        runtime: 'remote',
        app_version: '1.2.3'
      })
      expect(retirementEvents()[2]?.properties).not.toHaveProperty('host_app_version')
    } finally {
      compatObserver.close()
    }
  } finally {
    stopObserver?.()
    stopRelay?.()
    await shutdownTelemetry()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})

it.each(['DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED'])(
  'does not forward or settle remote outcomes when %s is set on the host',
  async (envVar) => {
    for (const variable of ['DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED']) {
      vi.stubEnv(variable, '')
    }
    const stop = installLegacyJournalRetirementRelay()
    const relay = getLegacyJournalRetirementRelay()!
    const maintain = vi.fn(async () => true)
    const notify = vi.fn()
    try {
      vi.stubEnv(envVar, ' True ')
      const reporter = new LegacyJournalRetirementReporter({ maintain }, '2.4.0', () => false)
      await reporter.report({ outcome: 'proving' })
      const disconnect = relay.subscribe('desktop', notify)
      expect(notify).not.toHaveBeenCalled()
      expect(relay.claim('desktop', 'desktop:consumer')).toBeNull()

      await reporter.report({ outcome: 'proof_complete', completeness: 'complete' })
      expect(notify).not.toHaveBeenCalled()
      expect(relay.claim('desktop', 'desktop:consumer')).toBeNull()

      vi.stubEnv(envVar, '')
      const claimed = relay.claim('desktop', 'desktop:consumer')
      expect(claimed?.event.outcome).toBe('proof_complete')

      vi.stubEnv(envVar, '1')
      await relay.settle('desktop:consumer', { receipt: claimed!.receipt, accepted: true })
      expect(maintain).not.toHaveBeenCalled()
      expect(relay.claim('desktop', 'desktop:consumer')).toBeNull()

      vi.stubEnv(envVar, '')
      const allowed = relay.claim('desktop', 'desktop:consumer')
      expect(allowed?.event.outcome).toBe('proof_complete')
      await relay.settle('desktop:consumer', { receipt: allowed!.receipt, accepted: true })
      expect(maintain).toHaveBeenCalledTimes(1)
      disconnect()
    } finally {
      stop()
      vi.unstubAllEnvs()
    }
  }
)
