import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '#shared/automations/history/automation-run'
import {
  AUTOMATION_RUN_EXTRA_FAILURE_CODES,
  AUTOMATION_RUN_FAILURE_COPY
} from '#shared/automations/history/automation-run-failure-copy'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import { openProfileStateDatabase } from '../persistence/profile-state/database/profile-state-database'
import {
  AUTOMATION_RUNS_ARRAY,
  AUTOMATION_RUNS_DOMAIN,
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE
} from '../persistence/profile-state/automation-runs/profile-state-automation-runs-model'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  type OrchestrationReaderClient,
  orchestrationReader
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import {
  readAutomationRunsDailyOutcomes,
  readOrchestrationDailyOutcomes
} from '../runtime/orchestration/db/telemetry/orchestration-outcomes-daily-read'
import { setDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { telemetryEventSampleRate, telemetryInstallSampleRate } from './event-sampling'
import { isPullRequestSidebarSampledInstallId } from '#shared/telemetry/schemas/telemetry-pull-request-sidebar-event-schemas'
import {
  createAutomationRunsDailyOutcomeReporter,
  createOrchestrationDailyOutcomeReporter
} from './daily-outcome-reporters'

const clientMocks = vi.hoisted(() => ({
  enabled: true,
  track: vi.fn((_event: unknown, _payload: unknown) => true)
}))

vi.mock('./client', () => ({
  isTelemetryEnabled: () => clientMocks.enabled,
  track: (event: unknown, payload: unknown) => clientMocks.track(event, payload)
}))

const DAY1_START = '2026-12-22T00:00:00.000Z'
const DAY2_START = '2026-12-23T00:00:00.000Z'
const NOW_DAY2 = Date.parse('2026-12-23T05:00:00.000Z')
const tempDirs: string[] = []
const dbs: OrchestrationDb[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-outcome-telemetry-'))
  tempDirs.push(dir)
  return dir
}

function makeDiskStore(onFlushStart?: () => Promise<void> | void) {
  const dir = makeTempDir()
  const path = join(dir, 'settings.json')
  const write = (s: GlobalSettings) => writeFileSync(path, JSON.stringify(s))
  const read = (): GlobalSettings => JSON.parse(readFileSync(path, 'utf8'))
  write(
    createGlobalSettingsFixture({
      telemetry: { optedIn: true, installId: 'test-install', existedBeforeTelemetryRelease: false }
    })
  )
  const getProfileStorageDirectory = vi.fn(() => dir)
  const updateSettingsAndFlush = vi.fn(
    async (
      _partial: Partial<GlobalSettings>,
      opts?: {
        shouldUpdate?: (cur: GlobalSettings) => boolean
        deriveUpdates?: (cur: GlobalSettings) => Partial<GlobalSettings>
      }
    ) => {
      const cur = read()
      if (opts?.shouldUpdate && !opts.shouldUpdate(cur)) {
        return cur
      }
      const next = { ...cur, ...(opts?.deriveUpdates ? opts.deriveUpdates(cur) : {}) }
      write(next)
      await onFlushStart?.()
      return next
    }
  )
  return {
    read,
    write,
    store: { getProfileStorageDirectory, getSettings: read, updateSettingsAndFlush }
  }
}

function spyReadFile(
  fn: (path: string, read: string, args: unknown, signal?: AbortSignal) => Promise<unknown>
) {
  return vi.spyOn(orchestrationReader(), 'readFile').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub serves only the daily outcome read under test.
    fn as typeof OrchestrationReaderClient.prototype.readFile
  )
}

function isOrchReadArgs(
  args: unknown
): args is Parameters<typeof readOrchestrationDailyOutcomes>[1] {
  return typeof args === 'object' && args !== null && 'includeWin32Claude' in args
}

function isAutoReadArgs(
  args: unknown
): args is Parameters<typeof readAutomationRunsDailyOutcomes>[1] {
  return typeof args === 'object' && args !== null && 'usageDay' in args
}

function installJuliandayCounter(db: OrchestrationDb) {
  let evaluations = 0
  db.db.function('julianday', (value: unknown) => {
    evaluations++
    const text = String(value)
    const ms = Date.parse(text.includes('T') ? text : `${text.replace(' ', 'T')}Z`)
    return Number.isNaN(ms) ? null : ms / 86_400_000 + 2440587.5
  })
  return (fn: () => void) => {
    evaluations = 0
    fn()
    return evaluations
  }
}

beforeEach(() => {
  clientMocks.enabled = true
  clientMocks.track.mockReset().mockReturnValue(true)
  setDesktopProfileTelemetryOwner('/test-profile')
})

afterEach(() => {
  setDesktopProfileTelemetryOwner(null)
  vi.restoreAllMocks()
  closeOrchestrationReader()
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('outcome telemetry invariants', () => {
  it('samples daily events in reporters rather than track()', () => {
    expect(telemetryEventSampleRate('orchestration_outcomes_daily', {}, 0, () => undefined)).toBe(1)
    expect(telemetryEventSampleRate('automation_runs_daily', {}, 0, () => undefined)).toBe(1)
    const found = { provider: 'grok', result: 'reset_found', prompt_open: false }
    const noReset = { provider: 'grok', result: 'no_reset', reason: 'no_period', prompt_open: true }
    expect(eventSchemas.native_chat_reset_continue.safeParse(found).success).toBe(true)
    expect(
      eventSchemas.native_chat_reset_continue.safeParse({ ...found, reason: 'no_period' }).success
    ).toBe(false)
    expect(
      [found, noReset, { result: 'sent' }].map((p) =>
        telemetryEventSampleRate('native_chat_reset_continue', p, 0, () => undefined)
      )
    ).toEqual([1, 1, 0.1])

    let sampledId = ''
    let unsampledId = ''
    for (let i = 0; i < 5_000 && (!sampledId || !unsampledId); i += 1) {
      const candidate = `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`
      if (isPullRequestSidebarSampledInstallId(candidate)) {
        sampledId ||= candidate
      } else {
        unsampledId ||= candidate
      }
    }
    expect(telemetryInstallSampleRate('pull_request_page_opened', {}, sampledId)).toBe(0.1)
    expect(telemetryInstallSampleRate('pull_request_page_action', {}, sampledId)).toBe(0.1)
    expect(telemetryInstallSampleRate('pull_request_page_opened', {}, unsampledId)).toBe(0)
    expect(telemetryInstallSampleRate('pull_request_page_action', {}, unsampledId)).toBe(0)
  })

  it('classifies operator_close, worktree_create, malformed start_options, and excludes 23:45 mail regardless of prune time', async () => {
    const path = join(makeTempDir(), 'orchestration.db')
    const db = new OrchestrationDb(path)
    dbs.push(db)
    const raw = db.db
    const msg = raw.prepare(
      `INSERT INTO messages (id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at, delivered_at, pointer_enter_pending) VALUES (?, 'run_legacy_local', 'current_delivery', 'w', 'c', 's', '', ?, ?, ?, ?, ?)`
    )
    msg.run('m_res', 'question', 0, '2026-12-22 10:00:00', '2026-12-22 10:01:00', 0)
    raw
      .prepare(
        `INSERT INTO structured_mail_sends (mailbox_handle, message_id, session_id, operation_id, minted_at_ms) VALUES ('c', 'm_res', 's1', 'op1', 1)`
      )
      .run()
    msg.run('m_q', 'question', 1, '2026-12-22 10:10:00', null, 0)
    raw
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, to_bot_id, purpose, depth, record, taken_by) VALUES ('m_q', 'rk', 'b1', 'question', 0, '{}', 'session:chat1')`
      )
      .run()
    msg.run('m_pend', 'status', 0, '2026-12-22 10:20:00', null, 1)
    msg.run('m_hb', 'heartbeat', 0, '2026-12-22 10:35:00', null, 0)
    msg.run('m_2345', 'status', 0, '2026-12-22 23:45:00', null, 0)
    msg.run('m_next', 'status', 0, '2026-12-23 00:05:00', null, 0)

    const addWorker = (
      handle: string,
      state: string,
      stage: string,
      status: string,
      extra?: {
        agent?: string
        raw?: string
        term?: string
        rev?: string
        fetch?: string
        federated?: boolean
        hostScope?: string | null
      },
      completedAt = DAY1_START
    ) => {
      const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
      const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        startOptions: extra?.agent ? { agent: extra.agent } : {},
        ...(extra?.federated
          ? {
              federation: {
                environmentId: 'env_remote',
                environmentName: 'Remote',
                peerFingerprint: 'fp_remote',
                protocolVersion: 1
              }
            }
          : {})
      })
      raw
        .prepare(
          `UPDATE dispatch_contexts SET status=?, termination_reason=?, created_at=?, completed_at=?, capability_revoked_at=?, brief_fetched_at=?, assignee_handle=?, host_scope=? WHERE id=?`
        )
        .run(
          status,
          extra?.term ?? null,
          DAY1_START,
          completedAt,
          extra?.rev ?? null,
          extra?.fetch ?? null,
          extra?.federated ? null : handle,
          extra?.hostScope ?? null,
          dispatch.id
        )
      raw
        .prepare(
          `UPDATE worker_dispatches SET state=?, stage=?, agent_terminal_handle=? WHERE dispatch_id=?`
        )
        .run(state, stage, handle, dispatch.id)
      if (extra?.raw !== undefined) {
        raw
          .prepare(`UPDATE worker_dispatches SET start_options=? WHERE dispatch_id=?`)
          .run(extra.raw, dispatch.id)
      }
    }

    addWorker('t_op1', 'failed', 'agent_readiness', 'circuit_broken', {
      agent: 'claude',
      term: 'operator_close'
    })
    addWorker('t_op2', 'failed', 'dispatch_input', 'failed', {
      agent: 'claude',
      term: 'operator_close',
      fetch: DAY1_START
    })
    addWorker('t_wt', 'failed', 'worktree_create', 'failed')
    addWorker('t_bad', 'succeeded', 'settled', 'completed', { raw: '{malformed' })
    const localScope = JSON.stringify({ kind: 'local', hostId: 'local' })
    addWorker('t_ri', 'failed', 'agent_readiness', 'failed', {
      agent: 'claude',
      hostScope: localScope
    })
    addWorker('t_fed', 'failed', 'agent_readiness', 'failed', {
      agent: 'claude',
      fetch: DAY1_START,
      federated: true
    })
    addWorker('t_ssh', 'failed', 'agent_readiness', 'failed', {
      agent: 'claude',
      fetch: DAY1_START,
      hostScope: JSON.stringify({ kind: 'ssh', targetId: 'ssh_1' })
    })
    addWorker('t_wsl', 'failed', 'agent_readiness', 'failed', {
      agent: 'claude',
      fetch: DAY1_START,
      hostScope: JSON.stringify({ kind: 'wsl', hostId: 'local', distro: 'Ubuntu' })
    })
    addWorker('t_setup', 'failed', 'setup_wait', 'failed', {
      agent: 'claude',
      hostScope: localScope
    })
    addWorker('t_pe', 'failed', 'process_exited', 'failed')
    addWorker('t_asl', 'failed', 'agent_session_lost', 'failed')
    addWorker('t_rel', 'failed', 'released', 'failed')
    addWorker('t_acc', 'failed', 'accepted', 'failed')
    addWorker('t_rcb', 'failed', 'retained_chat_before_brief', 'failed')
    addWorker('t_ra', 'failed', 'remote_attach', 'failed')
    addWorker('t_wr', 'failed', 'worktree_resolve', 'failed')
    addWorker('t_corr', 'failed', 'settled', 'failed', { rev: DAY1_START }, DAY2_START)

    const day1 = readOrchestrationDailyOutcomes(db, {
      usageDay: '2026-12-22',
      includeWin32Claude: true
    })
    expect(
      eventSchemas.orchestration_outcomes_daily.parse({ ...day1.payload, sample_rate: 0.1 })
    ).toMatchObject({
      usage_day: '2026-12-22',
      sample_rate: 0.1,
      mail_eligible: 3,
      mail_unread: 2,
      mail_chat_held: 1,
      mail_enter_pending: 1,
      questions_eligible: 2,
      questions_taken: 1,
      questions_unread_without_taker: 1,
      workers_succeeded: 1,
      workers_failed: 13,
      workers_stopped: 2,
      workers_failed_circuit_broken: 0,
      workers_failed_worktree_creating: 1,
      workers_failed_setup_wait: 1,
      workers_failed_agent_readiness: 4,
      workers_failed_process_exited: 1,
      workers_failed_agent_session_lost: 1,
      workers_failed_released: 1,
      workers_failed_accepted: 1,
      workers_failed_retained_chat_before_brief: 1,
      workers_failed_remote_attach: 1,
      workers_failed_worktree_resolve: 1,
      win32_claude_terminal_workers: 2,
      win32_claude_terminal_brief_fetched: 1,
      win32_claude_terminal_readiness_or_input_failed: 1
    })
    expect(
      eventSchemas.orchestration_outcomes_daily.safeParse({
        ...day1.payload,
        sample_rate: 0.1,
        body: 'private'
      }).success
    ).toBe(false)
    const day2 = readOrchestrationDailyOutcomes(db, {
      usageDay: '2026-12-23',
      includeWin32Claude: false
    })
    expect(day2.payload.workers_failed).toBe(0)

    vi.spyOn(Math, 'random').mockReturnValue(0.01)
    spyReadFile(async (_p, _read, args) => {
      if (!isOrchReadArgs(args)) {
        throw new Error('unexpected read args')
      }
      return readOrchestrationDailyOutcomes(db, args)
    })
    for (const pruneIso of ['2026-12-23T00:10:00.000Z', '2026-12-23T05:00:00.000Z']) {
      vi.spyOn(Date, 'now').mockReturnValue(Date.parse(pruneIso))
      const done = Promise.withResolvers<void>()
      const captured: unknown[] = []
      clientMocks.track.mockImplementation((_event: unknown, payload: unknown) => {
        captured.push(payload)
        done.resolve()
        return true
      })
      const reporter = createOrchestrationDailyOutcomeReporter(makeDiskStore().store)
      await reporter(path, null, new AbortController().signal)
      await done.promise
      expect(captured).toEqual([expect.objectContaining({ mail_eligible: 3 })])
    }
  })

  it('bounds mail SQLite evaluations above 20,000 rows, throws on incomplete days, and does not claim the report', async () => {
    const dbPath = join(makeTempDir(), 'orchestration-large.db')
    const db = new OrchestrationDb(dbPath)
    dbs.push(db)
    const raw = db.db
    const ins = raw.prepare(
      `INSERT INTO messages (id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at) VALUES (?, 'run_legacy_local', 'current_delivery', 'w', 'c', 's', '', 'status', 0, ?)`
    )
    const appendNewer = (start: number, count: number) => {
      raw.exec('BEGIN')
      try {
        if (start === 0) {
          ins.run('m_old', '2026-12-21 23:00:00')
          ins.run('m_in', '2026-12-22 12:00:00')
        }
        for (let i = start; i < start + count; i++) {
          ins.run(`m_new_${i}`, '2026-12-23 01:00:00')
        }
        raw.exec('COMMIT')
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
    }
    const countJd = installJuliandayCounter(db)
    const readMail = () =>
      readOrchestrationDailyOutcomes(db, {
        usageDay: '2026-12-22',
        includeWin32Claude: false
      })

    appendNewer(0, 21_000)
    const small = countJd(() => expect(readMail).toThrow(/mail scan limit/))
    appendNewer(21_000, 4_000)
    const large = countJd(() => expect(readMail).toThrow(/mail scan limit/))
    expect(small).toBe(20_001)
    expect(large).toBe(small)

    vi.spyOn(Date, 'now').mockReturnValue(NOW_DAY2)
    vi.spyOn(Math, 'random').mockReturnValue(0.01)
    spyReadFile(async (_p, _read, args) => {
      if (!isOrchReadArgs(args)) {
        throw new Error('unexpected read args')
      }
      return readOrchestrationDailyOutcomes(db, args)
    })
    const disk = makeDiskStore()
    await createOrchestrationDailyOutcomeReporter(disk.store)(
      dbPath,
      null,
      new AbortController().signal
    )
    await Promise.resolve()
    expect(disk.store.updateSettingsAndFlush).not.toHaveBeenCalled()
    expect(disk.read().telemetry?.orchestrationOutcomesDay).toBeUndefined()
    expect(clientMocks.track).not.toHaveBeenCalled()
  })

  it('bounds Windows worker reads at 4,999 complete, 5,000 throwing, and caps newer-suffix date evaluations', () => {
    const db = new OrchestrationDb(join(makeTempDir(), 'orchestration-win32.db'))
    dbs.push(db)
    const countJd = installJuliandayCounter(db)
    const raw = db.db
    const insCtx = raw.prepare(
      `INSERT INTO dispatch_contexts (id, run_id, task_id, status, created_at, assignee_handle) VALUES (?, 'run_legacy_local', ?, 'dispatched', ?, ?)`
    )
    const insWork = raw.prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, stage, agent_terminal_handle, start_options) VALUES (?, 'ready', 'ready', ?, '{"agent":"claude"}')`
    )
    let seq = 0
    const appendWorkers = (createdAts: readonly string[]) => {
      raw.exec('BEGIN')
      try {
        for (const createdAt of createdAts) {
          const id = `d_${seq}`
          const handle = `t_${seq}`
          insCtx.run(id, `task_${seq}`, createdAt, handle)
          insWork.run(id, handle)
          seq++
        }
        raw.exec('COMMIT')
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
    }
    const readWin = () =>
      readOrchestrationDailyOutcomes(db, {
        usageDay: '2026-12-22',
        includeWin32Claude: true
      })

    appendWorkers(Array.from({ length: 4_999 }, () => '2026-12-22T12:00:00.000Z'))
    expect(readWin().payload.win32_claude_terminal_workers).toBe(4_999)

    appendWorkers(['2026-12-22T12:00:00.000Z'])
    expect(readWin).toThrow(/Windows workers scan limit/)

    raw.exec('DELETE FROM worker_dispatches; DELETE FROM dispatch_contexts;')
    appendWorkers([
      '2026-12-21T23:00:00.000Z',
      '2026-12-22T12:00:00.000Z',
      ...Array.from({ length: 6_000 }, () => '2026-12-23T01:00:00.000Z')
    ])
    const winSmall = countJd(() => expect(readWin).toThrow(/Windows workers scan limit/))
    appendWorkers(Array.from({ length: 2_000 }, () => '2026-12-23T01:00:00.000Z'))
    const winLarge = countJd(() => expect(readWin).toThrow(/Windows workers scan limit/))
    expect(winSmall).toBe(5_001)
    expect(winLarge).toBe(winSmall)
  })

  it('projects automation runs via ordinal index, counts runs before appended older rows, fails on missing meta, and enforces the 10,000-row limit', async () => {
    const startMs = Date.parse(DAY1_START)
    const endMs = Date.parse(DAY2_START)
    const seedDb = (runs: unknown[], withMeta = true) => {
      const dbPath = join(makeTempDir(), 'profile-state.db')
      const { db } = openProfileStateDatabase(dbPath, 'default')
      if (withMeta) {
        db.prepare(
          `INSERT OR REPLACE INTO ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} (domain, presence, domain_version, revision, updated_at, content_hash) VALUES (?, ?, 1, 1, 1, 'h')`
        ).run(AUTOMATION_RUNS_DOMAIN, AUTOMATION_RUNS_ARRAY)
      } else {
        db.exec(`DROP TABLE ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}`)
      }
      const ins = db.prepare(
        `INSERT INTO ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} (run_id, ordinal, payload, content_hash, revision, updated_at) VALUES (?, ?, ?, 'h', 1, 1)`
      )
      db.exec('BEGIN')
      try {
        runs.forEach((r, i) => ins.run(`r${i}`, i, JSON.stringify(r)))
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return { db, dbPath }
    }

    const { db: db1, dbPath } = seedDb([
      { status: 'completed', chatSessionId: 'old', createdAt: startMs - 1 },
      { status: 'completed', chatSessionId: 'c1', createdAt: startMs + 1000 },
      {
        status: 'dispatch_failed',
        terminalPaneKey: 'p1',
        errorCode: 'agentCommandMissing',
        createdAt: startMs + 2000
      },
      { status: 'dispatch_failed', errorCode: 'runCancelled', createdAt: startMs + 3000 },
      {
        status: 'dispatch_failed',
        launchedAt: startMs + 4000,
        sessionKind: 'chat',
        error: AUTOMATION_RUN_CANCELLED_ERROR,
        createdAt: startMs + 4000
      },
      { status: 'dispatch_failed', createdAt: startMs + 5000 },
      { status: 'dispatch_failed', errorCode: 'unknownCode', createdAt: startMs + 6000 },
      { status: 'dispatch_failed', chatSessionId: 'c-old', createdAt: startMs + 6100 },
      {
        status: 'dispatch_failed',
        chatSessionId: 'c-coded',
        errorCode: 'agentUsageLimit',
        createdAt: startMs + 6200
      },
      {
        status: 'dispatch_failed',
        terminalPaneKey: 'p-blocked',
        errorCode: 'agentBlockedTrust',
        createdAt: startMs + 6300
      },
      {
        status: 'dispatch_failed',
        terminalPaneKey: 'p-foreign',
        errorCode: 'futureHostCode',
        createdAt: startMs + 6400
      },
      { status: 'skipped_precheck', createdAt: startMs + 7000 },
      {
        status: 'dispatched',
        launchedAt: startMs + 8000,
        sessionKind: 'terminal',
        createdAt: startMs + 8000
      },
      { status: 'completed', chatSessionId: 'new', createdAt: endMs + 1000 },
      { status: 'completed', chatSessionId: 'imported', createdAt: startMs - 1 }
    ])
    db1.close()

    const res = handleOrchestrationRead({
      id: 1,
      path: dbPath,
      read: 'automationRunsDailyOutcomes',
      args: { usageDay: '2026-12-22' }
    })
    if (
      !res.ok ||
      !res.value ||
      typeof res.value !== 'object' ||
      !('payload' in res.value) ||
      !res.value.payload ||
      typeof res.value.payload !== 'object'
    ) {
      throw new Error(res.ok ? 'unexpected reader value' : res.error)
    }
    expect(
      eventSchemas.automation_runs_daily.parse({ ...res.value.payload, sample_rate: 0.1 })
    ).toMatchObject({
      chat_completed: 1,
      chat_failed: 2,
      chat_failed_uncoded: 1,
      chat_cancelled: 1,
      terminal_failed: 3,
      terminal_failed_uncoded: 1,
      terminal_open: 1,
      prelaunch_cancelled: 1,
      prelaunch_failed: 2,
      failed_missing_code: 2,
      failed_unrecognized_code: 2,
      failed_code_agentCommandMissing: 1,
      failed_code_agentUsageLimit: 1,
      failed_code_agentBlockedTrust: 1
    })
    for (const code of AUTOMATION_RUN_EXTRA_FAILURE_CODES) {
      expect(Object.hasOwn(AUTOMATION_RUN_FAILURE_COPY, code)).toBe(false)
    }
    expect(
      eventSchemas.automation_runs_daily.safeParse({
        ...res.value.payload,
        sample_rate: 0.1,
        failed_code_runCancelled: 1
      }).success
    ).toBe(false)
    expect(
      eventSchemas.automation_runs_daily.safeParse({
        ...res.value.payload,
        sample_rate: 0.1,
        raw_error: 'secret'
      }).success
    ).toBe(false)
    const emptyRead = handleOrchestrationRead({
      id: 2,
      path: dbPath,
      read: 'automationRunsDailyOutcomes',
      args: { usageDay: '2026-12-20' }
    })
    expect(emptyRead.ok && emptyRead.value).toMatchObject({ empty: true })
    expect(emptyRead.ok && (emptyRead.value as { payload: object }).payload).not.toHaveProperty(
      'chat_failed_uncoded'
    )

    const read = (db: ReturnType<typeof seedDb>['db']) =>
      readAutomationRunsDailyOutcomes(db, { usageDay: '2026-12-22' })
    const { db: broken } = seedDb([], false)
    expect(() => read(broken)).toThrow()
    broken.close()

    const instrumentJsonAndPlan = (db: ReturnType<typeof seedDb>['db']) => {
      let sqlEvaluations = 0
      db.function('json_valid', (raw: unknown) => {
        sqlEvaluations++
        try {
          JSON.parse(String(raw))
          return 1
        } catch {
          return 0
        }
      })
      const origPrepare = db.prepare.bind(db)
      vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
        const stmt = origPrepare(sql)
        if (new RegExp(`FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}\\b`).test(sql)) {
          const plan = origPrepare(`EXPLAIN QUERY PLAN ${sql}`)
            .all()
            .map((r) => String(r.detail ?? ''))
            .join(' | ')
          expect(plan).toContain('idx_profile_state_automation_runs_ordinal')
          expect(plan).not.toContain('TEMP B-TREE')
        }
        return stmt
      })
      return () => sqlEvaluations
    }

    vi.spyOn(Date, 'now').mockReturnValue(NOW_DAY2)
    vi.spyOn(Math, 'random').mockReturnValue(0.01)

    const { db: overflowDb } = seedDb(
      Array.from({ length: 10_001 }, (_, i) => ({
        status: 'completed',
        chatSessionId: `o${i}`,
        createdAt: i === 1 ? startMs - 1 : startMs + 1000 + i
      }))
    )
    const overflowEvals = instrumentJsonAndPlan(overflowDb)
    expect(() => read(overflowDb)).toThrow(/scan limit/)
    expect(overflowEvals()).toBe(0)
    spyReadFile(async (_p, _read, args) => {
      if (!isAutoReadArgs(args)) {
        throw new Error('unexpected read args')
      }
      return readAutomationRunsDailyOutcomes(overflowDb, args)
    })
    const overflowDisk = makeDiskStore()
    await createAutomationRunsDailyOutcomeReporter(overflowDisk.store)()
    expect(overflowDisk.store.updateSettingsAndFlush).not.toHaveBeenCalled()
    expect(overflowDisk.read().telemetry?.automationRunsOutcomesDay).toBeUndefined()
    expect(clientMocks.track).not.toHaveBeenCalled()
    overflowDb.close()

    const { db: exactDb } = seedDb(
      Array.from({ length: 10_000 }, (_, i) => ({
        status: 'completed',
        chatSessionId: `c${i}`,
        createdAt: startMs + 1000 + i
      }))
    )
    const exactEvals = instrumentJsonAndPlan(exactDb)
    expect(read(exactDb).payload.chat_completed).toBe(10_000)
    expect(exactEvals()).toBe(10_000)
    spyReadFile(async (_p, _read, args) => {
      if (!isAutoReadArgs(args)) {
        throw new Error('unexpected read args')
      }
      return readAutomationRunsDailyOutcomes(exactDb, args)
    })
    const exactDisk = makeDiskStore()
    await createAutomationRunsDailyOutcomeReporter(exactDisk.store)()
    expect(exactDisk.read().telemetry?.automationRunsOutcomesDay).toBe(20809)
    expect(clientMocks.track).toHaveBeenCalledWith(
      'automation_runs_daily',
      expect.objectContaining({ chat_completed: 10_000, sample_rate: 0.1 })
    )
    clientMocks.track.mockClear()
    exactDb.close()

    const { db: hugeDb } = seedDb(
      Array.from({ length: 20_000 }, (_, i) => ({
        status: 'completed',
        chatSessionId: `h${i}`,
        createdAt: startMs - 100_000 + i
      }))
    )
    const hugeEvals = instrumentJsonAndPlan(hugeDb)
    expect(() => read(hugeDb)).toThrow(/scan limit/)
    expect(hugeEvals()).toBe(0)
    hugeDb.close()
  })

  it('enforces claim-before-capture, consent changes during flush, off/sampled-out/restart, and read deadline/abort', async () => {
    const snap = { usage_day: '2026-12-22', chat_completed: 1 }
    vi.spyOn(Date, 'now').mockReturnValue(NOW_DAY2)
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.05)
    let nextRead:
      | ((signal?: AbortSignal) => Promise<{ empty: boolean; payload: typeof snap }>)
      | null = null
    const readFileSpy = spyReadFile(async (_p, _r, _a, s) =>
      nextRead ? nextRead(s) : { empty: false, payload: snap }
    )

    for (const resumed of [false, true]) {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const disk = makeDiskStore(() => {
        entered.resolve()
        return release.promise
      })
      const pending = createAutomationRunsDailyOutcomeReporter(disk.store)()
      await entered.promise
      expect(clientMocks.track).not.toHaveBeenCalled()
      if (resumed) {
        const cur = disk.read()
        disk.write({ ...cur, telemetry: { ...cur.telemetry!, sharingResumedDay: '2026-12-22' } })
      }
      release.resolve()
      await pending
      expect(disk.read().telemetry?.automationRunsOutcomesDay).toBe(20809)
      if (resumed) {
        expect(clientMocks.track).not.toHaveBeenCalled()
      } else {
        expect(clientMocks.track).toHaveBeenCalledWith('automation_runs_daily', {
          ...snap,
          sample_rate: 0.1
        })
      }
      clientMocks.track.mockClear()
    }

    // Telemetry off: zero path lookup, read, claim, or capture.
    clientMocks.enabled = false
    readFileSpy.mockClear()
    const off = makeDiskStore()
    await createAutomationRunsDailyOutcomeReporter(off.store)()
    expect(off.store.getProfileStorageDirectory).not.toHaveBeenCalled()
    expect(readFileSpy).not.toHaveBeenCalled()
    expect(off.store.updateSettingsAndFlush).not.toHaveBeenCalled()
    expect(clientMocks.track).not.toHaveBeenCalled()
    clientMocks.enabled = true

    // Sampled out: zero reads, one durable claim, no new draw after restart.
    randomSpy.mockClear().mockReturnValue(0.5)
    const out = makeDiskStore()
    await createAutomationRunsDailyOutcomeReporter(out.store)()
    expect(randomSpy).toHaveBeenCalledTimes(1)
    expect(readFileSpy).not.toHaveBeenCalled()
    expect(out.read().telemetry?.automationRunsOutcomesDay).toBe(20809)
    randomSpy.mockClear().mockReturnValue(0.01)
    await createAutomationRunsDailyOutcomeReporter(out.store)()
    expect(randomSpy).not.toHaveBeenCalled()
    expect(readFileSpy).not.toHaveBeenCalled()
    expect(clientMocks.track).not.toHaveBeenCalled()

    randomSpy.mockReturnValue(0.05)
    for (const abortCaller of [false, true]) {
      const deadline = new AbortController()
      const stop = new AbortController()
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
      const late = Promise.withResolvers<{ empty: boolean; payload: typeof snap }>()
      let readSignal: AbortSignal | undefined
      nextRead = (signal) => {
        readSignal = signal
        return late.promise
      }
      const disk = makeDiskStore()
      const pending = createAutomationRunsDailyOutcomeReporter(disk.store)(stop.signal)
      expect(readSignal?.aborted).toBe(false)
      expect(timeout).toHaveBeenCalledWith(3000)
      const controller = abortCaller ? stop : deadline
      controller.abort()
      expect(readSignal?.aborted).toBe(true)
      await pending
      late.resolve({ empty: false, payload: snap })
      await Promise.resolve()
      expect(disk.store.updateSettingsAndFlush).not.toHaveBeenCalled()
      expect(clientMocks.track).not.toHaveBeenCalled()
    }
  })
})
