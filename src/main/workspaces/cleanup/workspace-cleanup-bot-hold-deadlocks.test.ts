import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pruneAutomationRuns } from '#shared/automations/history/automation-run-retention'
import type { Repo } from '#shared/repository/repo-types'
import { openJournalDatabase } from '../../native-chat/agent-session-journal/database/journal-database'
import { openJournalDomainDatabase } from '../../native-chat/agent-session-journal/database/journal-domain-database'
import type Database from '../../sqlite/sync-database'
import { publishSyntheticExit } from '../../ipc/pty/runtime/kill'
import type * as OrcaJournalWorker from '../../ai-vault/scanners/orca-journal/session-scanner-orca-journal-worker'
import {
  disposeRealOrcaJournalWorker,
  realOrcaJournalWorker
} from '../../ai-vault/scanners/orca-journal/session-scanner-orca-journal-worker.test-fixture'
import { Store } from '../../persistence/loading-store/store'
import { PtyExitProof } from '../../pty/process-retirement/pty-exit-proof'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { sweepStoppedWorkerTerminals } from '../../runtime/orchestration/terminal-authority/release/stopped-worker-terminal-release'
import { observeTerminalWorkerExit } from '../../runtime/orchestration/workers/lifecycle/worker-exit-observation'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence
} from './scan/workspace-cleanup-bot-holds'
import {
  hasBotOrchestrationHold,
  readBotOrchestrationSnapshot
} from './scan/workspace-cleanup-bot-orchestration'
import { checkPersistedChatsExist } from './workspace-cleanup-bot-usage-limit'

vi.mock(
  '../../ai-vault/scanners/orca-journal/session-scanner-orca-journal-worker',
  async (importOriginal) => realOrcaJournalWorker(await importOriginal<typeof OrcaJournalWorker>())
)

const NOW = 1_800_000_000_000
const OLD = NOW - 10 * 24 * 60 * 60 * 1000
const repo: Repo = { id: 'r1', path: '/tmp/r1', displayName: 'app', badgeColor: '#000', addedAt: 0 }
const botOwner = { botId: 'b1', how: 'created', installationId: 'i1' }
const dbs: OrchestrationDb[] = []
const dirs: string[] = []
const mkSum = (worktreeId: string, branch: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies summary fields read by evaluators.
  ({
    workspaceKind: 'git',
    worktreeId,
    repoId: 'r1',
    path: worktreeId.slice(4),
    branch,
    createdAt: OLD,
    lastActivityAt: OLD,
    agents: []
  }) as never

afterEach(() => {
  disposeRealOrcaJournalWorker()
  dbs.splice(0).forEach((db) => db.close())
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

describe('bot workspace cleanup hold deadlocks', () => {
  it('holds for a chat database that has chats or cannot be read, not for one without chats', async () => {
    const stateDirectory = () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-ul-'))
      dirs.push(dir)
      return dir
    }
    const seed = ({ db }: { db: Database.Database }, chat: boolean) => {
      if (chat) {
        db.exec(`INSERT INTO agent_session_records VALUES ('chat-1', '{}')`)
      }
      db.close()
    }
    const seedCurrent = (dir: string, chat: boolean) =>
      seed(openJournalDomainDatabase(join(dir, 'agent-session-domain.db')), chat)
    const seedLegacy = (dir: string, chat: boolean) =>
      seed(openJournalDatabase(join(dir, 'agent-session-journal.db')), chat)

    const absent = stateDirectory()
    expect(await checkPersistedChatsExist(absent)).toBe(false)

    const empty = stateDirectory()
    seedCurrent(empty, false)
    seedLegacy(empty, false)
    expect(await checkPersistedChatsExist(empty)).toBe(false)

    const zeroBytes = stateDirectory()
    writeFileSync(join(zeroBytes, 'agent-session-domain.db'), '')
    expect(await checkPersistedChatsExist(zeroBytes)).toBe(false)

    const withChat = stateDirectory()
    seedCurrent(withChat, true)
    expect(await checkPersistedChatsExist(withChat)).toBe(true)

    const legacyChat = stateDirectory()
    seedCurrent(legacyChat, false)
    seedLegacy(legacyChat, true)
    expect(await checkPersistedChatsExist(legacyChat)).toBe(true)

    // A released v3 journal: saved history, but none of the record tables that conversion adds.
    const unconverted = stateDirectory()
    const v3 = openJournalDatabase(join(unconverted, 'agent-session-journal.db')).db
    v3.exec(`DROP TABLE agent_session_records; DROP TABLE agent_session_tabs;
      INSERT INTO journal_sessions VALUES ('chat-1', 'w1', 'e1'); PRAGMA user_version = 3`)
    v3.close()
    expect(await checkPersistedChatsExist(unconverted)).toBe(true)

    await expect(checkPersistedChatsExist(join(absent, '\0bad'))).rejects.toMatchObject({
      code: 'ERR_INVALID_ARG_VALUE'
    })

    const corrupt = stateDirectory()
    writeFileSync(join(corrupt, 'agent-session-domain.db'), 'not a database'.repeat(512))
    await expect(checkPersistedChatsExist(corrupt)).rejects.toThrow('file is not a database')

    const corruptLegacy = stateDirectory()
    seedCurrent(corruptLegacy, false)
    writeFileSync(join(corruptLegacy, 'agent-session-journal.db'), 'not a database'.repeat(512))
    await expect(checkPersistedChatsExist(corruptLegacy)).rejects.toThrow('file is not a database')
  })

  it('bounds reused-PTY run pruning, unblocks pruned/deleted runs on ok storage, and fails closed on corrupt/malformed storage', () => {
    const run = (id: string, status: string, t: number, p?: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention/holds read these fields only.
      ({
        id,
        automationId: 'a1',
        status,
        createdAt: t,
        scheduledFor: t,
        terminalPtyId: p ?? null
      }) as never
    const extra = Array.from({ length: 150 }, (_, i) => run(`r-${i}`, 'completed', i + 2, 'p1'))
    const pruned = pruneAutomationRuns([run('active', 'dispatched', 1), ...extra], 100)
    const ids = new Set(pruned.map((r) => r.id))
    expect(pruned).toHaveLength(100)
    expect([ids.has('active'), ids.has('r-149'), ids.has('r-0')]).toEqual([true, true, false])

    const sOf = (o: Record<string, unknown>) => new Store({ serializedState: JSON.stringify(o) })
    const [badR, badD] = [sOf({ automationRuns: {} }), sOf({ automations: {}, automationRuns: [] })]
    const iOf = (s: Store) => buildBotAutomationIndex(s)
    expect([
      iOf(sOf({})).status,
      iOf(sOf({ automations: [], automationRuns: [] })).readRun('old').status,
      iOf(badR).readRun('old').status,
      iOf(badD).status
    ]).toEqual(['ok', 'ok', 'unverified', 'unverified'])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds read id, bot, workspaceMode, enabled.
    const auto = { id: 'a1', bot: botOwner, workspaceMode: 'new_per_run', enabled: true } as never
    const prov = { kind: 'created-by-automation', automationId: 'a1', automationRunId: 'old' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds read provenance and botOwner.
    const meta = { linkedPR: null, botOwner, automationProvenance: prov } as never
    const summary = mkSum('r1::/tmp/wt-auto', 'refs/heads/bot/task')
    const merge = { headInDefaultBranch: true, aheadOfDefault: 0 }
    const git = { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW, merge }
    const e = (autos: never[], listAutomationRuns: () => never[], unverified = false) => {
      const store = partialRuntimeStore({
        getRepos: () => [repo],
        getWorktreeMeta: () => meta,
        listAutomations: () => autos,
        listAutomationRuns,
        isAutomationStorageUnverified: () => unverified
      })
      return evaluateBotWorkspaceEvidence({
        summary,
        repo,
        store,
        prCache: {},
        botHomeKeys: new Set(),
        input: { reasons: [], blockers: [], lastActivityAt: OLD, git },
        automationIndex: buildBotAutomationIndex(store),
        orchestrationSnapshot: { status: 'absent' },
        botItemsHolds: { status: 'absent' },
        heldFileWorktreeIds: new Set(),
        isSharedFolderMember: false,
        ownInstallationId: 'i1',
        now: NOW
      })
    }
    const ok = { blockers: [], qualifiesForBotWorkspace: true }
    const unv = ['bot-storage-unverified']
    const err = () => {
      throw new Error('corrupt')
    }
    expect([e([auto], () => [run('n1', 'completed', 4)]), e([], () => [])]).toEqual([ok, ok])
    expect([
      e([auto], () => [run('old', 'dispatched', 1)]).blockers,
      e([auto], err).blockers,
      e([auto], () => [], badR.isAutomationStorageUnverified()).blockers,
      e([], () => [], badD.isAutomationStorageUnverified()).blockers
    ]).toEqual([['bot-work-active'], unv, unv, unv])
  })

  it('releases certified-exited stopped/abandoned worker terminals while preserving uncertified, shutdown-acknowledged, user_kept, user_owned, live, and retained succeeded rows', async () => {
    const noop = () => {}
    const onPtyExit = vi.fn()
    const pDeps = {
      runtime: { parts: { exits: { onPtyExit }, ptyHost: { markPtyLivenessUnverifiable: noop } } },
      rememberSyntheticKillExit: noop,
      sendPtyExitToRenderer: noop
    }
    publishSyntheticExit(pDeps, 'p1', -1, 'i1', PtyExitProof.from('shutdown-acknowledged', 'i1'))
    publishSyntheticExit(pDeps, 'p2', -1, 'i2', PtyExitProof.from('absent', 'i2'))
    expect(onPtyExit.mock.calls).toEqual([
      ['p1', -1, 'i1'],
      ['p2', -1, 'i2', { hostExitConfirmed: true }]
    ])

    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    db.db.exec(`INSERT INTO runs (id, objective) VALUES ('run-1', 'bot')`)
    const inc = (d: string) =>
      `pty-${d}:${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`
    const seed = (d: string, st: string, opt?: [string, string] | false) => {
      const wt = `r1::/tmp/w-${d}`
      const [own, rsn] = Array.isArray(opt) ? opt : ['owned', 'user_requested']
      db.db.exec(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, status) VALUES ('d-${d}', 'run-1', 't_${d}', '${st === 'succeeded' ? 'completed' : 'failed'}'); INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, effects) VALUES ('d-${d}', '${st}', 'awaiting_agent', '${wt}', ${opt === false ? 'NULL' : `'term_${d}'`}, '[{"kind":"worktree","id":"${wt}","action":"created_child"}]'); ${opt === false ? '' : `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, process_incarnation, host_scope, ownership_state, release_state, retained_reason, updated_at) VALUES ('res_${d}', 'd-${d}', 'd-${d}', '${wt}', 'term_${d}', '${inc(d)}', '{"kind":"local","hostId":"local"}', '${own}', 'retained', '${rsn}', datetime('now', '-2 minutes'));`}`
      )
      return `res_${d}`
    }
    const a = seed('1', 'abandoned')
    const u = seed('2', 'abandoned', ['owned', 'user_kept'])
    const o = seed('3', 'abandoned', ['user_owned', 'user_takeover'])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exit path reads only getDb and notify.
    const fDeps = { getDb: () => db, notify: noop } as never
    const ex = (d: string, processDeathCertified: boolean) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exit path reads handle, incarnation, exited/certified flags.
      ({
        handle: `term_${d}`,
        processIncarnation: inc(d),
        processExited: true,
        processDeathCertified
      }) as never
    const fire = (d: string, c: boolean) => observeTerminalWorkerExit(db, 'e1', ex(d, c), fDeps)
    const r = (id: string) => db.workerTerminals.getWorkerTerminalResource(id)
    const rs = (id: string) => r(id)?.release_state
    fire('1', false)
    expect(rs(a)).toBe('retained')
    ;['1', '2', '3'].forEach((d) => fire(d, true))
    expect([rs(a), r(u)?.retained_reason, r(o)?.ownership_state]).toEqual([
      'released',
      'user_kept',
      'user_owned'
    ])

    const swept = [seed('4', 'abandoned'), seed('5', 'abandoned'), seed('6', 'succeeded')]
    const live = async (i: string) => (i === inc('5') ? 'live' : 'exited')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep stub provides DB and liveness hooks.
    const sRt = {
      parts: {
        orchestration: { getExistingOrchestrationDb: () => db },
        ptyHost: { inspectTerminalProcessIncarnationLiveness: live },
        workers: { getExactWorkerProviderSession: () => null }
      }
    } as never
    await sweepStoppedWorkerTerminals(sRt, () => false)
    expect(swept.map(rs)).toEqual(['released', 'retained', 'retained'])

    seed('tl', 'stopping', false)
    db.workerStops.settleWorkerStop('d-tl')
    expect(db.workerDispatches.getWorkerDispatch('d-tl')?.stage).toBe('released')

    const w = ['r1::/tmp/w-1', 'r1::/tmp/w-4', 'r1::/tmp/w-tl']
    const getOrchestrationDb = () => db
    const s = readBotOrchestrationSnapshot({ getOrchestrationDb, worktreeIds: w, bots: [] })
    expect(
      s.status === 'ok' && w.map((id) => s.byWorktreeId.get(id)?.hasActiveOrRetainedWorker)
    ).toEqual([false, false, false])
  })

  it('clears a stopped released paired worker closed ask while keeping active, answerable, unacked, local, living-target and other-report holds', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const peer = db.peerRuns.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: 'run_home', conversationId: 'peerconv_0123456789ab', label: 'home' }
    })
    const localRun = db.runs.createRun({
      objective: 'local',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    type SeedOpts = {
      runId?: string
      ds?: string
      ws?: string
      rel?: boolean
      q?: 'pending' | 'closed'
      to?: string
      ack?: boolean
      esc?: boolean
      live2?: boolean
    }
    const seed = (tag: string, o: SeedOpts = {}) => {
      const [runId, wt, d, t, rel] = [
        o.runId ?? peer.run_id,
        `r1::/tmp/pq-${tag}`,
        `ctx_${tag}`,
        `task_${tag}`,
        o.rel ?? true
      ]
      db.tasks.createTask({ id: t, spec: tag, runId })
      db.db
        .prepare(
          'INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status) VALUES (?, ?, ?, ?, ?)'
        )
        .run(d, runId, t, `term_${tag}`, o.ds ?? 'failed')
      db.db
        .prepare(
          'INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, effects) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(
          d,
          o.ws ?? 'stopped',
          rel ? 'released' : 'process_stopped',
          wt,
          `term_${tag}`,
          JSON.stringify([{ kind: 'worktree', id: wt, action: 'created_child' }])
        )
      db.db
        .prepare(
          `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, host_scope, ownership_state, release_state) VALUES (?, ?, ?, ?, ?, '{"kind":"local","hostId":"local"}', ?, ?)`
        )
        .run(
          `res_${tag}`,
          d,
          d,
          wt,
          `term_${tag}`,
          rel ? 'released' : 'owned',
          rel ? 'released' : 'retained'
        )
      const created = db.questions.createQuestion({
        runId,
        dispatchId: d,
        askerHandle: `term_${tag}`,
        question: `Q ${tag}`,
        ...(o.to ? { to: o.to } : {})
      })
      if ((o.q ?? 'closed') === 'closed') {
        db.questions.closeQuestionsForDispatch(d)
      }
      if (o.ack ?? true) {
        const relay = db.db
          .prepare(
            `SELECT sequence FROM federation_relay_items WHERE dispatch_id = ? AND direction = 'to_home' AND message_id = ?`
          )
          .get(peer.conversation_id, created.message.id)
        if (typeof relay?.sequence === 'number') {
          db.relayAcks.acknowledgeFederationRelay({
            dispatchId: peer.conversation_id,
            direction: 'to_home',
            throughSequence: relay.sequence
          })
        }
      }
      if (o.esc) {
        db.messages.insertMessage({
          from: `dispatch:${d}`,
          to: `run:${runId}`,
          subject: 'Exited',
          body: 'exited',
          type: 'escalation',
          runId,
          senderDispatchId: d
        })
      }
      if (o.live2) {
        db.tasks.createTask({ id: `${t}_2`, spec: `${tag}-2`, runId })
        db.db
          .prepare(
            `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status) VALUES (?, ?, ?, ?, 'dispatched')`
          )
          .run(`${d}_2`, runId, `${t}_2`, `term_${tag}_2`)
        db.db
          .prepare(
            `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, effects) VALUES (?, 'ready', 'input_accepted', ?, ?, '[]')`
          )
          .run(`${d}_2`, wt, `term_${tag}_2`)
      }
      return wt
    }
    const peerUnacked = db.peerRuns.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: 'run_home_2', conversationId: 'peerconv_9876543210fe', label: 'home2' }
    })
    const cases: [string, boolean][] = [
      [seed('stopped'), false],
      [seed('unacked', { runId: peerUnacked.run_id, ack: false }), true],
      [seed('pending', { ds: 'dispatched', ws: 'ready', rel: false, q: 'pending' }), true],
      [seed('succeeded', { ds: 'completed', ws: 'succeeded' }), true],
      [seed('unreleased', { rel: false }), true],
      [seed('living_target', { to: 'dispatch:ctx_pending', ack: false }), true],
      [seed('local_run', { runId: localRun.id, ack: false }), true],
      [seed('escalation', { esc: true }), true],
      [seed('second_worker', { live2: true }), true]
    ]
    const snap = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => db,
      worktreeIds: cases.map(([wt]) => wt),
      bots: []
    })
    expect(snap.status).toBe('ok')
    if (snap.status !== 'ok') {
      return
    }
    expect(cases.map(([wt]) => hasBotOrchestrationHold(snap.byWorktreeId.get(wt)))).toEqual(
      cases.map(([, held]) => held)
    )
    expect(snap.byWorktreeId.get(cases[0]![0])?.hasUnreadReport).toBe(false)
  })
})
