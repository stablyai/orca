import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '../../shared/automations/history/automation-run'
import { createGlobalSettingsFixture } from '../../shared/settings/global-settings-test-fixture'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AutomationRunsDailyProps } from '../../shared/telemetry/schemas/telemetry-orchestration-outcome-event-schemas'
import type { SshChannelMultiplexer } from '../ssh/protocol/ssh-channel-multiplexer'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import { MAIN_OWNED_TELEMETRY_EVENTS } from '../ipc/telemetry'
import { openProfileStateDatabase } from '../persistence/profile-state/database/profile-state-database'
import {
  AUTOMATION_RUNS_ARRAY,
  AUTOMATION_RUNS_DOMAIN,
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE
} from '../persistence/profile-state/automation-runs/profile-state-automation-runs-model'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationReaderClient } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import { readOrchestrationDailyOutcomes } from '../runtime/orchestration/db/telemetry/orchestration-outcomes-daily-read'
import {
  createWslHookInstallTracker,
  installWslGuestHooks
} from '../agent-hooks/wsl-relay/wsl-hook-fs-adapter'
import { wslHookRelayStateKey } from '../agent-hooks/wsl-relay/wsl-hook-relay-state-key'
import { telemetryEventSampleRate } from './event-sampling'
import {
  createAutomationRunsDailyOutcomeReporter,
  createOrchestrationDailyOutcomeReporter
} from './daily-outcome-reporters'

const DAY1_START = '2026-12-22T00:00:00.000Z'
const DAY2_START = '2026-12-23T00:00:00.000Z'
const DAY3_START = '2026-12-24T00:00:00.000Z'
const tempDirs: string[] = []
const dbs: OrchestrationDb[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-outcome-telemetry-'))
  tempDirs.push(dir)
  return dir
}

function openTempOrchDb(): { db: OrchestrationDb; path: string } {
  const path = join(makeTempDir(), 'orchestration.db')
  const db = new OrchestrationDb(path)
  dbs.push(db)
  return { db, path }
}

afterEach(() => {
  closeOrchestrationReader()
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('outcome telemetry schemas and sampling', () => {
  it('registers all three events as main-owned, tenth-sampled, and strict', () => {
    for (const name of [
      'orchestration_outcomes_daily',
      'automation_runs_daily',
      'wsl_hook_install'
    ] as const) {
      expect(MAIN_OWNED_TELEMETRY_EVENTS.has(name)).toBe(true)
      expect(telemetryEventSampleRate(name, {}, Date.parse(DAY1_START), () => undefined)).toBe(0.1)
      expect(eventSchemas[name]).toBeDefined()
    }
    expect(
      eventSchemas.wsl_hook_install.safeParse({
        result: 'failed',
        reason: 'bundle_missing',
        installed_count: 0,
        failed_count: 0,
        distro: 'Ubuntu'
      }).success
    ).toBe(false)
  })
})

describe('orchestration_outcomes_daily projection on seeded orchestration DB', () => {
  it('classifies reserved/withdrawn mail, question takes, cross-day & corrected workers, and win32 inline vs pointer', () => {
    const { db } = openTempOrchDb()
    const raw = db.db
    const insertMsg = (
      id: string,
      opts: {
        type?: string
        read?: number
        deliveredAt?: string | null
        pend?: number
        createdAt: string
        contract?: string
      }
    ) => {
      raw
        .prepare(
          `INSERT INTO messages (id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at, delivered_at, pointer_enter_pending)
           VALUES (?, 'run_legacy_local', ?, 'w', 'c', 's', '', ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          opts.contract ?? 'current_delivery',
          opts.type ?? 'status',
          opts.read ?? 0,
          opts.createdAt,
          opts.deliveredAt ?? null,
          opts.pend ?? 0
        )
    }

    // Day 1 mail: reserved question (even with delivered_at), withdrawn question, taken question,
    // ambiguous question, enter-pending, offered-unread, never-offered, heartbeat, legacy_direct, and <1h old.
    insertMsg('m_reserved', {
      type: 'question',
      read: 0,
      deliveredAt: '2026-12-22 10:01:00',
      createdAt: '2026-12-22 10:00:00'
    })
    raw
      .prepare(
        `INSERT INTO structured_mail_sends (mailbox_handle, message_id, session_id, operation_id, minted_at_ms)
         VALUES ('c', 'm_reserved', 's1', 'op1', 1)`
      )
      .run()
    raw
      .prepare(
        `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, taken_by)
         VALUES ('m_reserved', 'run_legacy_local', 'd0', 'w', 'session:s1')`
      )
      .run()

    insertMsg('m_withdrawn', {
      type: 'question',
      read: 1,
      createdAt: '2026-12-22 10:05:00'
    })
    raw
      .prepare(
        `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, taken_by)
         VALUES ('m_withdrawn', 'run_legacy_local', 'd0', 'w', 'dropped:withdrawn')`
      )
      .run()

    insertMsg('m_q_taken', { type: 'question', read: 1, createdAt: '2026-12-22 10:10:00' })
    raw
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, to_bot_id, purpose, depth, record, taken_by)
         VALUES ('m_q_taken', 'rk', 'b1', 'question', 0, '{}', 'session:chat1')`
      )
      .run()

    insertMsg('m_q_reply', { type: 'question', read: 1, createdAt: '2026-12-22 10:11:00' })
    raw
      .prepare(
        `INSERT INTO remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id, taken_by)
         VALUES ('m_q_reply', 'conv1', 'run_legacy_local', 'env1', 'd0', 'reply')`
      )
      .run()

    insertMsg('m_q_ambiguous', { type: 'question', read: 0, createdAt: '2026-12-22 10:12:00' })
    raw
      .prepare(
        `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, taken_by)
         VALUES ('m_q_ambiguous', 'run_legacy_local', 'd0', 'w', 'terminal:t1')`
      )
      .run()
    raw
      .prepare(
        `INSERT INTO remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id, taken_by)
         VALUES ('m_q_ambiguous', 'conv2', 'run_legacy_local', 'env1', 'd0', 'session:s2')`
      )
      .run()

    insertMsg('m_enter', { read: 0, pend: 1, createdAt: '2026-12-22 10:20:00' })
    insertMsg('m_offered', {
      read: 0,
      deliveredAt: '2026-12-22 10:25:00',
      createdAt: '2026-12-22 10:24:00'
    })
    insertMsg('m_never', { read: 0, createdAt: '2026-12-22 10:30:00' })
    insertMsg('m_hb', { type: 'heartbeat', read: 0, createdAt: '2026-12-22 10:35:00' })
    insertMsg('m_legacy', { contract: 'legacy_direct', read: 0, createdAt: '2026-12-22 10:36:00' })
    insertMsg('m_too_young', { read: 0, createdAt: '2026-12-22 23:40:00' })

    const addWorker = (opts: {
      agent?: string
      handle?: string | null
      state: string
      stage?: string
      status: string
      createdAt: string
      completedAt?: string | null
      revokedAt?: string | null
      briefFetchedAt?: string | null
    }) => {
      const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
      const { dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        startOptions: opts.agent ? { agent: opts.agent } : {}
      })
      raw
        .prepare(
          `UPDATE dispatch_contexts
           SET status = ?, created_at = ?, completed_at = ?, capability_revoked_at = ?, brief_fetched_at = ?, assignee_handle = ?
           WHERE id = ?`
        )
        .run(
          opts.status,
          opts.createdAt,
          opts.completedAt ?? null,
          opts.revokedAt ?? null,
          opts.briefFetchedAt ?? null,
          opts.handle ?? null,
          dispatch.id
        )
      raw
        .prepare(
          `UPDATE worker_dispatches SET state = ?, stage = ?, agent_terminal_handle = ? WHERE dispatch_id = ?`
        )
        .run(opts.state, opts.stage ?? 'settled', opts.handle ?? null, dispatch.id)
    }

    // Healthy win32 Claude worker that got its task inline (null brief_fetched_at), still ready >= 1h.
    addWorker({
      agent: 'claude',
      handle: 'term_inline',
      state: 'ready',
      status: 'dispatched',
      createdAt: '2026-12-22 12:00:00'
    })
    // Win32 Claude pointer-fetched worker created Day 1, completed Day 2 -> counted in Day 2 outcomes only.
    addWorker({
      agent: 'claude',
      handle: 'term_ptr',
      state: 'succeeded',
      status: 'completed',
      createdAt: '2026-12-22 12:05:00',
      completedAt: '2026-12-23 02:00:00',
      briefFetchedAt: '2026-12-22 12:06:00'
    })
    // Corrected settled report: completed_at rewritten into Day 2, but capability_revoked_at stays in Day 1.
    addWorker({
      agent: 'codex',
      handle: 'term_corr',
      state: 'failed',
      stage: 'settled',
      status: 'failed',
      createdAt: '2026-12-22 13:00:00',
      completedAt: '2026-12-23 03:00:00',
      revokedAt: '2026-12-22 13:30:00'
    })
    // Day 1 failures: circuit_broken (overrides stage), agent_readiness (also counts on win32 claude),
    // unrecognized stage, stopped, abandoned, and structured handle excluded from win32 terminal count.
    addWorker({
      agent: 'claude',
      handle: 'term_cb',
      state: 'failed',
      stage: 'dispatch_input',
      status: 'circuit_broken',
      createdAt: '2026-12-22 14:00:00',
      completedAt: '2026-12-22 14:01:00'
    })
    addWorker({
      agent: 'claude',
      handle: 'term_ready_fail',
      state: 'failed',
      stage: 'agent_readiness',
      status: 'failed',
      createdAt: '2026-12-22 14:10:00',
      completedAt: '2026-12-22 14:11:00'
    })
    addWorker({
      agent: 'claude',
      handle: 'structworker_1',
      state: 'stopped',
      status: 'failed',
      createdAt: '2026-12-22 14:20:00',
      completedAt: '2026-12-22 14:21:00'
    })
    addWorker({
      agent: 'codex',
      handle: 'term_ab',
      state: 'abandoned',
      status: 'failed',
      createdAt: '2026-12-22 14:30:00',
      completedAt: '2026-12-22 14:31:00'
    })

    const day1 = readOrchestrationDailyOutcomes(db, {
      usageDay: '2026-12-22',
      windowStartIso: DAY1_START,
      windowEndIso: DAY2_START,
      ageCutoffIso: '2026-12-22T23:00:00.000Z',
      includeWin32Claude: true
    })
    expect(eventSchemas.orchestration_outcomes_daily.parse(day1.payload)).toEqual(day1.payload)
    expect(day1.payload).toMatchObject({
      usage_day: '2026-12-22',
      mail_eligible: 8,
      mail_unread: 5,
      mail_chat_held: 1,
      mail_enter_pending: 1,
      mail_offered_unread: 1,
      mail_never_offered: 2,
      mail_closed: 3,
      questions_eligible: 5,
      questions_taken: 2,
      questions_unread_without_taker: 2,
      workers_succeeded: 0,
      workers_failed: 2,
      workers_stopped: 1,
      workers_abandoned: 1,
      workers_failed_circuit_broken: 1,
      workers_failed_agent_readiness: 1,
      workers_failed_dispatch_input: 0,
      win32_claude_terminal_workers: 4,
      win32_claude_terminal_brief_fetched: 1,
      win32_claude_terminal_readiness_or_input_failed: 2
    })

    const day2 = readOrchestrationDailyOutcomes(db, {
      usageDay: '2026-12-23',
      windowStartIso: DAY2_START,
      windowEndIso: DAY3_START,
      ageCutoffIso: '2026-12-23T23:00:00.000Z',
      includeWin32Claude: false
    })
    expect(day2.payload.workers_succeeded).toBe(1)
    expect(day2.payload.workers_failed).toBe(0)
    expect(day2.payload.win32_claude_terminal_workers).toBeUndefined()
  })
})

describe('automation_runs_daily via reader file path and durable daily claims', () => {
  it('projects normalized profile-state runs transiently without opening orchestration DB', async () => {
    const profileDbPath = join(makeTempDir(), 'profile-state.db')
    const { db } = openProfileStateDatabase(profileDbPath, 'default')
    const startMs = Date.parse(DAY1_START)
    const endMs = Date.parse(DAY2_START)
    db.prepare(
      `INSERT OR REPLACE INTO ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} (domain, presence, domain_version, revision, updated_at, content_hash) VALUES (?, ?, 1, 1, 1, 'h')`
    ).run(AUTOMATION_RUNS_DOMAIN, AUTOMATION_RUNS_ARRAY)
    const ins = db.prepare(
      `INSERT INTO ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} (run_id, ordinal, payload, content_hash, revision, updated_at) VALUES (?, ?, ?, 'h', 1, 1)`
    )
    const runs = [
      { status: 'completed', chatSessionId: 'c1', createdAt: startMs + 1000 },
      {
        status: 'dispatch_failed',
        terminalPaneKey: 'p1',
        errorCode: 'agentCommandMissing',
        createdAt: startMs + 2000
      },
      {
        status: 'dispatch_failed',
        dispatchedAt: startMs + 3000,
        errorCode: 'runCancelled',
        createdAt: startMs + 3000
      },
      {
        status: 'dispatch_failed',
        launchedAt: startMs + 4000,
        sessionKind: 'chat',
        error: AUTOMATION_RUN_CANCELLED_ERROR,
        createdAt: startMs + 4000
      },
      { status: 'dispatch_failed', createdAt: startMs + 5000 },
      { status: 'dispatch_failed', errorCode: 'unknownBrandNewCode', createdAt: startMs + 6000 },
      { status: 'skipped_precheck', createdAt: startMs + 7000 },
      {
        status: 'dispatched',
        launchedAt: startMs + 8000,
        sessionKind: 'terminal',
        createdAt: startMs + 8000
      },
      { status: 'completed', chatSessionId: 'old', createdAt: startMs - 1 }
    ]
    runs.forEach((r, i) => ins.run(`r${i}`, i, JSON.stringify(r)))
    db.close()

    const reader = new OrchestrationReaderClient()
    await expect(
      reader.readFile('', 'automationRunsDailyOutcomes', {
        usageDay: '2026-12-22',
        windowStartMs: startMs,
        windowEndMs: endMs
      })
    ).rejects.toThrow(/requires a database file path/)

    const res = handleOrchestrationRead({
      id: 1,
      path: profileDbPath,
      read: 'automationRunsDailyOutcomes',
      args: { usageDay: '2026-12-22', windowStartMs: startMs, windowEndMs: endMs }
    })
    expect(res.ok).toBe(true)
    if (
      !res.ok ||
      !res.value ||
      typeof res.value !== 'object' ||
      !('empty' in res.value) ||
      !('payload' in res.value)
    ) {
      throw new Error(res.ok ? 'unexpected reader value' : res.error)
    }
    expect(res.value.empty).toBe(false)
    expect(eventSchemas.automation_runs_daily.parse(res.value.payload)).toMatchObject({
      usage_day: '2026-12-22',
      chat_completed: 1,
      chat_cancelled: 1,
      terminal_failed: 1,
      terminal_open: 1,
      prelaunch_cancelled: 1,
      prelaunch_failed: 2,
      skipped_precheck: 1,
      failed_missing_code: 1,
      failed_unrecognized_code: 1,
      failed_code_agentCommandMissing: 1
    })
  })

  it('persists daily claims durably before capture, survives restart, and skips prior prune / opt-out / rollback', async () => {
    const dir = makeTempDir()
    const settingsPath = join(dir, 'settings.json')
    const writeSettings = (s: GlobalSettings) => writeFileSync(settingsPath, JSON.stringify(s))
    const readSettings = (): GlobalSettings => JSON.parse(readFileSync(settingsPath, 'utf8'))
    writeSettings(
      createGlobalSettingsFixture({
        telemetry: {
          optedIn: true,
          installId: 'test-install',
          existedBeforeTelemetryRelease: false
        }
      })
    )

    const makeDiskStore = () => ({
      getProfileStorageDirectory: () => dir,
      getSettings: () => readSettings(),
      updateSettingsAndFlush: async (
        _partial: Partial<GlobalSettings>,
        opts?: {
          shouldUpdate?: (cur: GlobalSettings) => boolean
          deriveUpdates?: (cur: GlobalSettings) => Partial<GlobalSettings>
        }
      ) => {
        const cur = readSettings()
        if (opts?.shouldUpdate && !opts.shouldUpdate(cur)) {
          return cur
        }
        const next = { ...cur, ...(opts?.deriveUpdates ? opts.deriveUpdates(cur) : {}) }
        writeSettings(next)
        return next
      }
    })

    const order: string[] = []
    const nowMs = Date.parse('2026-12-23T05:00:00.000Z')
    const emptyAutoPayload: AutomationRunsDailyProps = eventSchemas.automation_runs_daily.parse({
      usage_day: '2026-12-22',
      chat_completed: 1,
      chat_failed: 0,
      chat_cancelled: 0,
      chat_open: 0,
      terminal_completed: 0,
      terminal_failed: 0,
      terminal_cancelled: 0,
      terminal_open: 0,
      prelaunch_completed: 0,
      prelaunch_failed: 0,
      prelaunch_cancelled: 0,
      prelaunch_open: 0,
      skipped_precheck: 0,
      skipped_missed: 0,
      skipped_unavailable: 0,
      skipped_needs_interactive_auth: 0,
      failed_missing_code: 0,
      failed_unrecognized_code: 0
    })
    const readSnapshot = vi.fn(async () => ({ empty: false, payload: emptyAutoPayload }))
    const reporter1 = createAutomationRunsDailyOutcomeReporter({
      store: makeDiskStore(),
      isOwner: () => true,
      isEnabled: () => true,
      now: () => nowMs,
      readSnapshot,
      capture: () => {
        order.push(`capture:${readSettings().telemetry?.automationRunsOutcomesDay}`)
        return true
      }
    })
    await reporter1()
    expect(order).toEqual(['capture:20809'])

    // Simulated restart with fresh reporter on same persisted settings does not re-read or re-send.
    const reporter2 = createAutomationRunsDailyOutcomeReporter({
      store: makeDiskStore(),
      isOwner: () => true,
      isEnabled: () => true,
      now: () => nowMs,
      readSnapshot,
      capture: () => (order.push('repeat'), true)
    })
    await reporter2()
    // Clock rollback to an earlier day also does not backfill.
    const reporterRollback = createAutomationRunsDailyOutcomeReporter({
      store: makeDiskStore(),
      isOwner: () => true,
      isEnabled: () => true,
      now: () => nowMs - 86_400_000,
      readSnapshot,
      capture: () => (order.push('rollback'), true)
    })
    await reporterRollback()
    expect(readSnapshot).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['capture:20809'])

    // Orchestration reporter skips when a prior prune already crossed midnight.
    const orchRead = vi.fn(async () => {
      throw new Error('should not read')
    })
    const orchReporter = createOrchestrationDailyOutcomeReporter({
      store: makeDiskStore(),
      isOwner: () => true,
      isEnabled: () => true,
      now: () => nowMs,
      readSnapshot: orchRead
    })
    await orchReporter('/tmp/orch.db', Date.parse(DAY2_START) + 1000, new AbortController().signal)
    expect(orchRead).not.toHaveBeenCalled()
  })
})

describe('wsl_hook_install mixed results and per-distro session claim', () => {
  it('records mixed agent results once per normalized distro across retries', async () => {
    const muxStub = {
      isDisposed: () => false,
      request: vi.fn(async () => ({
        agents: ['claude', 'antigravity', 'codex'],
        versions: { claude: 'claude 1.0.0' }
      }))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installWslGuestHooks only invokes request() and isDisposed() on mux.
    const mux = muxStub as unknown as SshChannelMultiplexer
    const outcome = await installWslGuestHooks({
      mux,
      guestHome: '/home/u',
      codexHomePath: '/mnt/c/codex',
      distro: 'Ubuntu',
      settings: null,
      warn: vi.fn(),
      installCodex: async () => ({
        agent: 'codex',
        state: 'installed',
        configPath: '',
        managedHooksPresent: true,
        detail: null
      }),
      installHooks: async () => [
        {
          agent: 'claude',
          state: 'installed',
          configPath: '',
          managedHooksPresent: true,
          detail: null
        },
        {
          agent: 'antigravity',
          state: 'error',
          configPath: '',
          managedHooksPresent: false,
          failureKind: 'read',
          detail: 'eacces'
        }
      ]
    })
    expect(outcome).toEqual({
      result: 'partial',
      reason: 'agent_failed',
      installed_count: 2,
      failed_count: 1,
      claude: 'installed',
      antigravity: 'read',
      codex: 'installed'
    })
    expect(eventSchemas.wsl_hook_install.parse(outcome)).toEqual(outcome)

    const emitted: unknown[] = []
    const tracker = createWslHookInstallTracker(wslHookRelayStateKey, () => (o) => emitted.push(o))
    tracker.report('Ubuntu', outcome!)
    // Retry / case-variant / later pre-install fail for the same distro never emits again.
    tracker.report('ubuntu', { result: 'installed', installed_count: 1, failed_count: 0 })
    tracker.fail('UBUNTU', 'connection_lost')
    // Different distro gets its own single outcome.
    tracker.fail('Debian', 'bundle_missing')
    expect(emitted).toHaveLength(2)
    expect(emitted[1]).toEqual({
      result: 'failed',
      reason: 'bundle_missing',
      installed_count: 0,
      failed_count: 0
    })
  })
})
