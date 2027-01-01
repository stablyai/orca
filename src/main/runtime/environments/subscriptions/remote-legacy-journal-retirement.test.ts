// Guards PR 5 routine cleanup/retirement filtering: routine remote reports are consumed without retry or wire events, failures and partial failures still emit, invalid/throwing captures keep retry handling, and backend/serve/forwarder paths stay unchanged.

import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { LegacyJournalRetirementClaimParams } from '#shared/remote-runtime/protocol/legacy-journal-retirement-relay'
import type { Store } from '../../../persistence/loading-store/store'
import type { InitTelemetryOptions } from '../../../telemetry/client'
import type { LegacyJournalRetirementEvent } from '../../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-outcome'

const captured: { event: string; properties: Record<string, unknown> }[] = []
let throwOnCapture = false

class FakePostHog {
  optedOut = false
  optOut = () => Promise.resolve().then(() => void (this.optedOut = true))
  optIn = () => Promise.resolve().then(() => void (this.optedOut = false))
  flush = () => Promise.resolve()
  shutdown = () => Promise.resolve()
  on = () => () => {}
  capture(msg: { event: string; properties: Record<string, unknown> }): void {
    if (throwOnCapture) {
      throw new Error('capture failed')
    }
    if (!this.optedOut) {
      captured.push(msg)
    }
  }
}

vi.mock('posthog-node', () => ({ PostHog: FakePostHog }))
vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.9.0' }),
  hasAppEnvironment: () => true
}))
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))

const INSTALL_ID = '22222222-2222-4222-8222-222222222222'

function makeStore(optedIn = true): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp/orca-routine-cleanup-test'),
    telemetry: {
      optedIn,
      installId: INSTALL_ID,
      existedBeforeTelemetryRelease: false,
      sharingWasOff: false
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for telemetry client reads/writes.
  return {
    getSettings: () => settings,
    getActivityBarPosition: () => 'left',
    updateSettings: (updates: Partial<GlobalSettings>) => {
      settings = {
        ...settings,
        ...updates,
        telemetry: updates.telemetry
          ? { ...settings.telemetry, ...updates.telemetry }
          : settings.telemetry
      }
    }
  } as unknown as Store
}

function retirementEvent(
  overrides: Partial<LegacyJournalRetirementEvent> = {}
): LegacyJournalRetirementEvent {
  return {
    outcome: 'absent',
    reason: 'none',
    defer: 'none',
    artifact: 'unknown',
    error: 'none',
    deletes: true,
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
    elapsed_ms_bucket: 'unknown',
    ...overrides
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}

async function startClient(store: Store, options?: InitTelemetryOptions) {
  const client = await import('../../../telemetry/client')
  client.initTelemetry(store, (start) => start(), options)
  await flushMicrotasks()
  return client
}

async function claimOnce(
  event: unknown,
  hostAppVersion: unknown = '1.9.0'
): Promise<{
  calls: LegacyJournalRetirementClaimParams[]
  receipt: string
  close: () => void
}> {
  const { observeRemoteLegacyJournalRetirement } =
    await import('./remote-legacy-journal-retirement')
  const receipt = randomUUID()
  const calls: LegacyJournalRetirementClaimParams[] = []
  const observer = observeRemoteLegacyJournalRetirement(
    async (_runtimeId, params) => {
      calls.push(params)
      if (!params.result && !params.notAccepting) {
        return { receipt, event, hostAppVersion }
      }
      return null
    },
    () => true
  )
  observer.available('rt-1')
  await flushMicrotasks()
  return { calls, receipt, close: observer.close }
}

describe('routine cleanup and legacy journal retirement filtering', () => {
  const prevIdentity: unknown = Reflect.get(globalThis, 'ORCA_BUILD_IDENTITY')
  const prevKey: unknown = Reflect.get(globalThis, 'ORCA_POSTHOG_WRITE_KEY')
  const savedEnv: Record<string, string | undefined> = {}
  const envKeys = ['CI', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED']

  beforeEach(() => {
    captured.length = 0
    throwOnCapture = false
    for (const key of envKeys) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    Reflect.set(globalThis, 'ORCA_BUILD_IDENTITY', 'stable')
    Reflect.set(globalThis, 'ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
  })

  afterEach(async () => {
    const client = await import('../../../telemetry/client')
    client.setMainTelemetryForwarder(null)
    await client.shutdownTelemetry()
    client._setStoreForTests(null)
    const { setLegacyJournalRetirementHost } =
      await import('../../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-outcome')
    setLegacyJournalRetirementHost(undefined)
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
    Reflect.set(globalThis, 'ORCA_BUILD_IDENTITY', prevIdentity)
    Reflect.set(globalThis, 'ORCA_POSTHOG_WRITE_KEY', prevKey)
  })

  it('consumes valid remote routine retirement reports without emitting or retrying', async () => {
    await startClient(makeStore(true))

    const routineCases: Partial<LegacyJournalRetirementEvent>[] = [
      { outcome: 'absent' },
      { outcome: 'deleted', completeness: 'complete' },
      { outcome: 'deleted_before' },
      { outcome: 'proof_complete', deletes: false, completeness: 'complete' },
      { outcome: 'deferred', defer: 'same_version' },
      { outcome: 'deferred', defer: 'not_reconciled' },
      { outcome: 'deferred', defer: 'not_owner' },
      { outcome: 'deferred', defer: 'no_version' }
    ]

    for (const overrides of routineCases) {
      const { calls, receipt, close } = await claimOnce(retirementEvent(overrides))
      try {
        expect(calls).toHaveLength(2)
        expect(calls[1]?.result).toEqual({ receipt, accepted: true })
        expect(calls[1]?.notAccepting).toBeUndefined()
      } finally {
        close()
      }
    }
    expect(captured.filter((m) => m.event === 'legacy_journal_retirement')).toHaveLength(0)
  })

  it('emits remote failure/partial-failure retirement reports and keeps invalid/failed retry handling', async () => {
    await startClient(makeStore(true))

    const failureCases: Partial<LegacyJournalRetirementEvent>[] = [
      { outcome: 'delete_failed', error: 'storage', delete_step: 'unlink', delete_errno: 'EBUSY' },
      { outcome: 'refused', reason: 'source-corrupt', completeness: 'partial' },
      { outcome: 'proving', error: 'storage', completeness: 'partial' },
      { outcome: 'deferred', defer: 'leftover_files' },
      { outcome: 'deferred', defer: 'unsupported_storage' }
    ]

    for (const overrides of failureCases) {
      const { calls, receipt, close } = await claimOnce(retirementEvent(overrides), '1.8.5')
      try {
        expect(calls).toHaveLength(2)
        expect(calls[1]?.result).toEqual({ receipt, accepted: true })
      } finally {
        close()
      }
    }

    const emitted = captured.filter((m) => m.event === 'legacy_journal_retirement')
    expect(
      emitted.map((m) => [m.properties.outcome, m.properties.defer, m.properties.runtime])
    ).toEqual([
      ['delete_failed', 'none', 'remote'],
      ['refused', 'none', 'remote'],
      ['proving', 'none', 'remote'],
      ['deferred', 'leftover_files', 'remote'],
      ['deferred', 'unsupported_storage', 'remote']
    ])

    // Invalid routine payloads must NOT be treated as consumed.
    for (const [payload, version] of [
      [{ ...retirementEvent({ outcome: 'absent' }), unexpected: true }, '1.9.0'],
      [retirementEvent({ outcome: 'absent' }), 'not-a-version']
    ] as const) {
      const { calls, receipt, close } = await claimOnce(payload, version)
      try {
        expect(calls).toHaveLength(2)
        expect(calls[1]?.result).toEqual({ receipt, accepted: false })
        expect(calls[1]?.notAccepting).toBeUndefined()
      } finally {
        close()
      }
    }

    // Throwing captures on failures still report accepted: false.
    throwOnCapture = true
    const failedCapture = await claimOnce(
      retirementEvent({
        outcome: 'delete_failed',
        error: 'storage',
        delete_step: 'unlink',
        delete_errno: 'EIO'
      })
    )
    try {
      expect(failedCapture.calls).toHaveLength(2)
      expect(failedCapture.calls[1]?.result).toEqual({
        receipt: failedCapture.receipt,
        accepted: false
      })
    } finally {
      failedCapture.close()
    }
    expect(captured.filter((m) => m.event === 'legacy_journal_retirement')).toHaveLength(5)
  })

  it('commits local routine retirement reports without emitting and preserves local failures', async () => {
    const client = await startClient(makeStore(true))
    const { installLegacyJournalRetirementReporting } =
      await import('../../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-reporting')
    const { LegacyJournalRetirementReporter } =
      await import('../../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-outcome')
    installLegacyJournalRetirementReporting()

    const persisted: string[] = []
    const reporter = new LegacyJournalRetirementReporter(
      {
        maintain: async ({ value }) => {
          persisted.push(value)
          return true
        }
      },
      '1.9.0',
      () => true
    )

    await reporter.report({ outcome: 'absent' })
    await reporter.resendUnsent()
    expect(persisted).toHaveLength(1)
    expect(captured.filter((m) => m.event === 'legacy_journal_retirement')).toHaveLength(0)

    await reporter.report({ outcome: 'deferred', defer: 'leftover_files' })
    await reporter.report({
      outcome: 'delete_failed',
      error: 'storage',
      delete_step: 'unlink',
      delete_errno: 'EPERM'
    })
    expect(persisted).toHaveLength(3)
    expect(
      captured
        .filter((m) => m.event === 'legacy_journal_retirement')
        .map((m) => [m.properties.outcome, m.properties.defer, m.properties.runtime])
    ).toEqual([
      ['deferred', 'leftover_files', 'local'],
      ['delete_failed', 'none', 'local']
    ])

    // Direct invalid routine payload must return 'dropped', never 'routine_skipped'.
    expect(
      client.trackLegacyJournalRetirement({
        ...retirementEvent({ outcome: 'absent' }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intentional invalid payload for schema validation test.
        ...({ extra: 1 } as Record<string, unknown>)
      })
    ).toBe('dropped')
  })

  it('leaves backend owners, serve mode, and main forwarder unchanged', async () => {
    const { reportChatHistoryCleanupRun } =
      await import('../../../telemetry/deleted-chats-telemetry')
    const zero = { deleted: 0, bytes: 0, kept: 0, failed: 0 }
    const cleanDeleteRun = {
      trigger: 'hourly' as const,
      outcome: 'completed' as const,
      orcaChatsOn: true,
      transcriptsOn: true,
      elapsedMs: 42,
      telemetry: {
        outcome: 'completed' as const,
        nestedParents: 1,
        outOfScope: 0,
        agents: {
          orcaChats: zero,
          claude: zero,
          codex: { deleted: 2, bytes: 512, kept: 0, failed: 0 },
          otherAgents: zero
        },
        topKeptReason: 'none' as const
      }
    }

    for (const options of [
      { desktopCoreOwner: 'backend' as const },
      { desktopCoreOwner: 'backend_restarted' as const },
      { isServeMode: true }
    ]) {
      captured.length = 0
      const client = await startClient(makeStore(true), options)
      reportChatHistoryCleanupRun(cleanDeleteRun)
      expect(
        client.track('legacy_journal_retirement', {
          ...retirementEvent({ outcome: 'absent' }),
          runtime: 'local'
        })
      ).toBe(true)
      const remote = await claimOnce(retirementEvent({ outcome: 'absent' }))
      remote.close()
      expect(captured.map((m) => m.event)).toEqual([
        'chat_history_cleanup_run',
        'legacy_journal_retirement',
        'legacy_journal_retirement'
      ])
      await client.shutdownTelemetry()
    }

    // Main forwarder path (backend mode main process) forwards routine cleanup & retirement unchanged.
    const client = await import('../../../telemetry/client')
    client._setStoreForTests(null)
    const forwarded: string[] = []
    client.setMainTelemetryForwarder(async (name) => {
      forwarded.push(name)
      return true
    })
    reportChatHistoryCleanupRun(cleanDeleteRun)
    client.track('legacy_journal_retirement', {
      ...retirementEvent({ outcome: 'absent' }),
      runtime: 'local'
    })
    expect(forwarded).toEqual(['chat_history_cleanup_run', 'legacy_journal_retirement'])
  })
})
