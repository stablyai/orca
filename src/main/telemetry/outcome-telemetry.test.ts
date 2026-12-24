import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '../../shared/automations/history/automation-run'
import { createGlobalSettingsFixture } from '../../shared/settings/global-settings-test-fixture'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AutomationRunsDailyProps } from '../../shared/telemetry/schemas/telemetry-orchestration-outcome-event-schemas'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import type { SshChannelMultiplexer } from '../ssh/protocol/ssh-channel-multiplexer'
import { openProfileStateDatabase } from '../persistence/profile-state/database/profile-state-database'
import {
  AUTOMATION_RUNS_ARRAY,
  AUTOMATION_RUNS_DOMAIN,
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE
} from '../persistence/profile-state/automation-runs/profile-state-automation-runs-model'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import {
  readAutomationRunsDailyOutcomes,
  readOrchestrationDailyOutcomes
} from '../runtime/orchestration/db/telemetry/orchestration-outcomes-daily-read'
import { installWslGuestHooks } from '../agent-hooks/wsl-relay/wsl-hook-fs-adapter'
import { WslHookRelayManager } from '../agent-hooks/wsl-relay/wsl-hook-relay-manager'
import { telemetryEventSampleRate } from './event-sampling'
import {
  createAutomationRunsDailyOutcomeReporter,
  createOrchestrationDailyOutcomeReporter
} from './daily-outcome-reporters'

const DAY1_START = '2026-12-22T00:00:00.000Z'
const DAY2_START = '2026-12-23T00:00:00.000Z'
const DAY3_START = '2026-12-24T00:00:00.000Z'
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

afterEach(() => {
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
  it('rejects unknown properties and samples daily events in reporters rather than track()', () => {
    // oxfmt-ignore
    expect(eventSchemas.wsl_hook_install.safeParse({ result: 'failed', reason: 'bundle_missing', installed_count: 0, failed_count: 0, distro: 'Ubuntu' }).success).toBe(false)
    expect(telemetryEventSampleRate('orchestration_outcomes_daily', {}, 0, () => undefined)).toBe(1)
    expect(telemetryEventSampleRate('automation_runs_daily', {}, 0, () => undefined)).toBe(1)
    expect(telemetryEventSampleRate('wsl_hook_install', {}, 0, () => undefined)).toBe(0.1)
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
      createdAt: string,
      completedAt: string,
      extra?: { agent?: string; raw?: string; term?: string; rev?: string; fetch?: string }
    ) => {
      const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
      const { dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        startOptions: extra?.agent ? { agent: extra.agent } : {}
      })
      raw
        .prepare(
          `UPDATE dispatch_contexts SET status=?, termination_reason=?, created_at=?, completed_at=?, capability_revoked_at=?, brief_fetched_at=?, assignee_handle=? WHERE id=?`
        )
        .run(
          status,
          extra?.term ?? null,
          createdAt,
          completedAt,
          extra?.rev ?? null,
          extra?.fetch ?? null,
          handle,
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

    // operator_close before brief fetch -> workers_stopped (beats circuit_broken) & out of win32 cohort.
    // oxfmt-ignore
    addWorker('t_op1', 'failed', 'agent_readiness', 'circuit_broken', '2026-12-22 11:00:00', '2026-12-22 11:01:00', { agent: 'claude', term: 'operator_close' })
    // operator_close after brief fetch -> workers_stopped, in win32 cohort, never readiness/input failure.
    // oxfmt-ignore
    addWorker('t_op2', 'failed', 'dispatch_input', 'failed', '2026-12-22 11:10:00', '2026-12-22 11:11:00', { agent: 'claude', term: 'operator_close', fetch: '2026-12-22 11:10:30' })
    // oxfmt-ignore
    addWorker('t_wt', 'failed', 'worktree_create', 'failed', '2026-12-22 12:00:00', '2026-12-22 12:01:00', { agent: 'codex' })
    // oxfmt-ignore
    addWorker('t_bad', 'succeeded', 'settled', 'completed', '2026-12-22 12:10:00', '2026-12-22 12:11:00', { raw: '{malformed' })
    // oxfmt-ignore
    addWorker('t_ri', 'failed', 'agent_readiness', 'failed', '2026-12-22 14:10:00', '2026-12-22 14:11:00', { agent: 'claude' })
    // oxfmt-ignore
    addWorker('t_corr', 'failed', 'settled', 'failed', '2026-12-22 13:00:00', '2026-12-23 03:00:00', { agent: 'codex', rev: '2026-12-22 13:30:00' })

    const day1 = readOrchestrationDailyOutcomes(db, {
      usageDay: '2026-12-22',
      windowStartIso: DAY1_START,
      windowEndIso: DAY2_START,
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
      mail_closed: 1,
      questions_eligible: 2,
      questions_taken: 1,
      questions_unread_without_taker: 1,
      workers_succeeded: 1,
      workers_failed: 2,
      workers_stopped: 2,
      workers_failed_circuit_broken: 0,
      workers_failed_worktree_creating: 1,
      workers_failed_agent_readiness: 1,
      win32_claude_terminal_workers: 2,
      win32_claude_terminal_brief_fetched: 1,
      win32_claude_terminal_readiness_or_input_failed: 1
    })
    const day2 = readOrchestrationDailyOutcomes(db, {
      usageDay: '2026-12-23',
      windowStartIso: DAY2_START,
      windowEndIso: DAY3_START,
      includeWin32Claude: false
    })
    expect(day2.payload.workers_failed).toBe(0)

    for (const pruneIso of ['2026-12-23T00:10:00.000Z', '2026-12-23T05:00:00.000Z']) {
      const done = Promise.withResolvers<void>()
      const captured: number[] = []
      const reporter = createOrchestrationDailyOutcomeReporter({
        store: makeDiskStore().store,
        isOwner: () => true,
        isEnabled: () => true,
        now: () => Date.parse(pruneIso),
        random: () => 0.01,
        readSnapshot: async (_p, args) => readOrchestrationDailyOutcomes(db, args),
        capture: (p) => ((captured.push(p.mail_eligible), done.resolve()), true)
      })
      await reporter(path, null, new AbortController().signal)
      await done.promise
      expect(captured).toEqual([3])
    }
  })

  it('projects automation runs via ordinal index, fails on missing meta, and visits no more rows when old runs grow 10x', () => {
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
      runs.forEach((r, i) => ins.run(`r${i}`, i, JSON.stringify(r)))
      return { db, dbPath }
    }

    // oxfmt-ignore
    const { db: db1, dbPath } = seedDb([
      { status: 'completed', chatSessionId: 'old', createdAt: startMs - 1 },
      { status: 'completed', chatSessionId: 'c1', createdAt: startMs + 1000 },
      { status: 'dispatch_failed', terminalPaneKey: 'p1', errorCode: 'agentCommandMissing', createdAt: startMs + 2000 },
      { status: 'dispatch_failed', errorCode: 'runCancelled', createdAt: startMs + 3000 },
      { status: 'dispatch_failed', launchedAt: startMs + 4000, sessionKind: 'chat', error: AUTOMATION_RUN_CANCELLED_ERROR, createdAt: startMs + 4000 },
      { status: 'dispatch_failed', createdAt: startMs + 5000 },
      { status: 'dispatch_failed', errorCode: 'unknownCode', createdAt: startMs + 6000 },
      { status: 'skipped_precheck', createdAt: startMs + 7000 },
      { status: 'dispatched', launchedAt: startMs + 8000, sessionKind: 'terminal', createdAt: startMs + 8000 },
      { status: 'completed', chatSessionId: 'new', createdAt: endMs + 1000 }
    ])
    db1.close()

    const res = handleOrchestrationRead({
      id: 1,
      path: dbPath,
      read: 'automationRunsDailyOutcomes',
      args: { usageDay: '2026-12-22', windowStartMs: startMs, windowEndMs: endMs }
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

    const { db: broken } = seedDb([], false)
    try {
      expect(() =>
        readAutomationRunsDailyOutcomes(broken, {
          usageDay: '2026-12-22',
          windowStartMs: startMs,
          windowEndMs: endMs
        })
      ).toThrow()
    } finally {
      broken.close()
    }

    const measureVisits = (oldCount: number): number => {
      // oxfmt-ignore
      const { db } = seedDb([
        ...Array.from({ length: oldCount }, (_, i) => ({ status: 'completed', chatSessionId: `o${i}`, createdAt: startMs - 10_000 + i })),
        { status: 'completed', chatSessionId: 'w1', createdAt: startMs + 1000 },
        { status: 'completed', chatSessionId: 'w2', createdAt: startMs + 2000 },
        { status: 'completed', chatSessionId: 'n1', createdAt: endMs + 1000 }
      ])
      let visits = 0
      const origPrepare = db.prepare.bind(db)
      vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
        const stmt = origPrepare(sql)
        if (!new RegExp(`FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}\\b`).test(sql)) {
          return stmt
        }
        const plan = origPrepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all()
          .map((r) => String(r.detail ?? ''))
          .join(' | ')
        expect(plan).toContain('idx_profile_state_automation_runs_ordinal')
        expect(plan).not.toContain('TEMP B-TREE')
        return {
          ...stmt,
          all: (...args: Parameters<typeof stmt.all>) => {
            const rows = stmt.all(...args)
            visits += rows.length
            return rows
          },
          *iterate(...args: Parameters<typeof stmt.iterate>) {
            for (const row of stmt.iterate(...args)) {
              visits++
              yield row
            }
          }
        }
      })
      try {
        expect(
          readAutomationRunsDailyOutcomes(db, {
            usageDay: '2026-12-22',
            windowStartMs: startMs,
            windowEndMs: endMs
          }).payload.chat_completed
        ).toBe(2)
        return visits
      } finally {
        db.close()
      }
    }
    expect(measureVisits(200)).toBe(measureVisits(20))
  })

  it('enforces claim-before-capture, consent changes during flush, off/sampled-out/restart, and read deadline/abort', async () => {
    // oxfmt-ignore
    const snap: Omit<AutomationRunsDailyProps, 'sample_rate'> = { usage_day: '2026-12-22', chat_completed: 1, chat_failed: 0, chat_cancelled: 0, chat_open: 0, terminal_completed: 0, terminal_failed: 0, terminal_cancelled: 0, terminal_open: 0, prelaunch_completed: 0, prelaunch_failed: 0, prelaunch_cancelled: 0, prelaunch_open: 0, skipped_precheck: 0, skipped_missed: 0, skipped_unavailable: 0, skipped_needs_interactive_auth: 0, failed_missing_code: 0, failed_unrecognized_code: 0 }
    type AutoDeps = Parameters<typeof createAutomationRunsDailyOutcomeReporter>[0]
    const mk = (store: AutoDeps['store'], overrides: Partial<AutoDeps> = {}) =>
      createAutomationRunsDailyOutcomeReporter({
        store,
        isOwner: () => true,
        isEnabled: () => true,
        now: () => NOW_DAY2,
        random: () => 0.05,
        readSnapshot: async () => ({ empty: false, payload: snap }),
        ...overrides
      })

    // Durable claim awaited before capture (hold the flush promise).
    const entered1 = Promise.withResolvers<void>()
    const release1 = Promise.withResolvers<void>()
    const disk1 = makeDiskStore(() => (entered1.resolve(), release1.promise))
    const captured: AutomationRunsDailyProps[] = []
    const p1 = mk(disk1.store, { capture: (p) => (captured.push(p), true) })()
    await entered1.promise
    expect(captured).toHaveLength(0)
    release1.resolve()
    await p1
    expect(captured.map((p) => p.sample_rate)).toEqual([0.1])
    expect(disk1.read().telemetry?.automationRunsOutcomesDay).toBe(20809)

    // Sharing resumed during flush suppresses capture.
    const entered2 = Promise.withResolvers<void>()
    const release2 = Promise.withResolvers<void>()
    const disk2 = makeDiskStore(() => (entered2.resolve(), release2.promise))
    const cap2 = vi.fn(() => true)
    const p2 = mk(disk2.store, { capture: cap2 })()
    await entered2.promise
    const cur = disk2.read()
    disk2.write({ ...cur, telemetry: { ...cur.telemetry!, sharingResumedDay: '2026-12-22' } })
    release2.resolve()
    await p2
    expect(cap2).not.toHaveBeenCalled()

    // Telemetry off: zero path lookup, read, claim, or capture.
    const off = makeDiskStore()
    const offRead = vi.fn(async () => ({ empty: false, payload: snap }))
    const offCap = vi.fn(() => true)
    await mk(off.store, { isEnabled: () => false, readSnapshot: offRead, capture: offCap })()
    expect(off.store.getProfileStorageDirectory).not.toHaveBeenCalled()
    expect(offRead).not.toHaveBeenCalled()
    expect(off.store.updateSettingsAndFlush).not.toHaveBeenCalled()
    expect(offCap).not.toHaveBeenCalled()

    // Sampled out: zero reads, one durable claim, no new draw after restart.
    const out = makeDiskStore()
    const readSpy = vi.fn(async () => ({ empty: false, payload: snap }))
    const capSpy = vi.fn(() => true)
    const rand1 = vi.fn(() => 0.5)
    await mk(out.store, { random: rand1, readSnapshot: readSpy, capture: capSpy })()
    expect(rand1).toHaveBeenCalledTimes(1)
    expect(readSpy).not.toHaveBeenCalled()
    expect(out.read().telemetry?.automationRunsOutcomesDay).toBe(20809)
    const rand2 = vi.fn(() => 0.01)
    await mk(out.store, { random: rand2, readSnapshot: readSpy, capture: capSpy })()
    expect(rand2).not.toHaveBeenCalled()
    expect(readSpy).not.toHaveBeenCalled()
    expect(capSpy).not.toHaveBeenCalled()

    // Read past its 3s deadline or caller abort neither claims nor captures even on late resolution.
    const deadline = new AbortController()
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const late = Promise.withResolvers<{ empty: boolean; payload: typeof snap }>()
    const deadDisk = makeDiskStore()
    const deadCap = vi.fn(() => true)
    const pDead = mk(deadDisk.store, { readSnapshot: () => late.promise, capture: deadCap })()
    deadline.abort(new DOMException('timed out', 'TimeoutError'))
    await pDead
    late.resolve({ empty: false, payload: snap })
    await Promise.resolve()
    expect(timeoutSpy).toHaveBeenCalledWith(3_000)
    expect(deadDisk.store.updateSettingsAndFlush).not.toHaveBeenCalled()
    expect(deadCap).not.toHaveBeenCalled()

    const stop = new AbortController()
    const late2 = Promise.withResolvers<{ empty: boolean; payload: typeof snap }>()
    const stopDisk = makeDiskStore()
    const stopCap = vi.fn(() => true)
    const pStop = mk(stopDisk.store, { readSnapshot: () => late2.promise, capture: stopCap })(
      stop.signal
    )
    stop.abort()
    await pStop
    late2.resolve({ empty: false, payload: snap })
    await Promise.resolve()
    expect(stopDisk.store.updateSettingsAndFlush).not.toHaveBeenCalled()
    expect(stopCap).not.toHaveBeenCalled()
  })

  it('reports installer_threw and rethrows, calls installHooks for empty remoteAgents, and isolates throwing reporters', async () => {
    const makeMux = (agents: string[]): SshChannelMultiplexer => {
      const stub = {
        isDisposed: () => false,
        request: vi.fn(async () => ({ agents, versions: { claude: 'claude 1.0.0' } }))
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installWslGuestHooks only calls request() and isDisposed().
      return stub as unknown as SshChannelMultiplexer
    }

    const boom = new Error('sftp channel closed')
    const outcomes: unknown[] = []
    await expect(
      installWslGuestHooks({
        mux: makeMux(['claude']),
        guestHome: '/home/u',
        codexHomePath: null,
        distro: 'Ubuntu',
        settings: null,
        warn: vi.fn(),
        installCodex: async () => null,
        installHooks: async () => {
          throw boom
        },
        onOutcome: (o) => outcomes.push(o)
      })
    ).rejects.toBe(boom)
    expect(outcomes).toEqual([
      { result: 'failed', reason: 'installer_threw', installed_count: 0, failed_count: 0 }
    ])

    const seenAgents: unknown[] = []
    await expect(
      installWslGuestHooks({
        mux: makeMux(['codex']),
        guestHome: '/home/u',
        codexHomePath: '/mnt/c/codex',
        distro: 'Ubuntu',
        settings: null,
        warn: vi.fn(),
        // oxfmt-ignore
        installCodex: async () => ({ agent: 'codex', state: 'installed', configPath: '', managedHooksPresent: true, detail: null }),
        installHooks: async (_sftp, _home, opts) => (seenAgents.push(opts?.agents), []),
        onOutcome: () => {
          throw new Error('telemetry boom')
        }
      })
    ).resolves.toBeUndefined()
    expect(seenAgents).toEqual([[]])

    const emitted: unknown[] = []
    const mgr = new WslHookRelayManager({
      platform: () => 'win32',
      remoteHooksEnabled: () => true,
      managedHookSettings: () => null,
      blockedForExec: async () => null,
      hookCoordsEnv: () => ({ ORCA_AGENT_HOOK_PORT: '1234', ORCA_AGENT_HOOK_TOKEN: 'tok' }),
      resolveBundle: () => null,
      warn: vi.fn(),
      reportHookInstall: (o) => {
        emitted.push(o)
        throw new Error('reporter boom')
      }
    })
    await mgr.ensureForDistro('Ubuntu')
    await mgr.ensureForDistro('ubuntu')
    await mgr.ensureForDistro('Debian')
    expect(emitted).toEqual([
      { result: 'failed', reason: 'bundle_missing', installed_count: 0, failed_count: 0 },
      { result: 'failed', reason: 'bundle_missing', installed_count: 0, failed_count: 0 }
    ])
  })
})
