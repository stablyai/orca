import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pruneAutomationRuns } from '../../../shared/automations/history/automation-run-retention'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getDefaultWorkspaceCleanupRules,
  withEveryRuleOff
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  createHostPRCache,
  HOST_PR_BACKFILL_TTL_MS
} from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { repoIdsWithCachedOpenPR } from '../../github/pull-requests/refresh/host-pr-cache-read'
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
  evaluateBotWorkspaceEvidence,
  hasOpenOrUnverifiedReviewHold
} from './workspace-cleanup-bot-holds'
import { findBotCleanupPRBackfillIds } from './workspace-cleanup-host-evidence'
import { readBotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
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
const pr = (state: PRInfo['state'], url = 'https://github.com/o/a/pull/14', number = 14) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies PR fields read by cache/holds.
  ({ number, state, url, title: 'PR', checksStatus: 'success', updatedAt: '' }) as PRInfo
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
  it('refreshes stale unlinked closed PRs for enabled repos only', async () => {
    const w = 'r1::/tmp/wt-closed'
    const br = 'refs/heads/bot/closed'
    const prCache: Record<string, { data: PRInfo | null; fetchedAt: number }> = {
      'r1::bot/closed': { data: pr('closed'), fetchedAt: 0 },
      'r1::bot/unpinned': { data: pr('closed', ''), fetchedAt: 0 },
      'r1::bot/merged': { data: pr('merged', 'https://github.com/o/a/pull/15', 15), fetchedAt: 0 }
    }
    expect([...repoIdsWithCachedOpenPR([repo], prCache)]).toEqual([])
    expect([...repoIdsWithCachedOpenPR([repo], prCache, { includeClosed: true })]).toEqual(['r1'])

    let cache = { pr: { ...prCache }, issue: {} }
    let remote: PRInfo['state'] = 'closed'
    let now = NOW
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies botOwner and linkedPR.
    const meta = { linkedPR: null, botOwner } as never
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getGitHubCache: () => cache,
      setGitHubCache: (next) => (cache = next),
      getWorktreeMeta: (id) => (id === w ? meta : undefined)
    })
    const readPR = vi.fn(async (t: Repo, b: string, n: number) =>
      hc.record(t, b, { kind: 'found', pr: pr(remote, undefined, n), fetchedAt: now })
    )
    const h = 'a'.repeat(40)
    const wt = { id: w, repoId: 'r1', branch: br, head: h, linkedPR: null, isMainWorktree: false }
    const hc = createHostPRCache({
      store: { getGitHubCache: () => cache, setGitHubCache: (next) => (cache = next) },
      listWorktrees: async () => ({ worktrees: [wt], repos: [repo] }),
      readPR,
      now: () => now
    })
    const held = (at: number) =>
      hasOpenOrUnverifiedReviewHold({
        worktree: { branch: br, linkedPR: null },
        repo,
        prCache: cache.pr,
        now: at,
        readPrVerifiedAt: (r, b, n) => hc.verifiedAt?.(r, b, n)
      })
    expect(held(NOW)).toBe(true)

    const rules = getDefaultWorkspaceCleanupRules()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies hostPRCache only.
    const runtime = { hostPRCache: hc } as never
    const pick = (r: typeof rules) =>
      findBotCleanupPRBackfillIds({
        summaries: [mkSum(w, br)],
        repos: new Map([['r1', repo]]),
        policies: new Map([['r1', { source: 'global', rules: r, inactiveActionSupported: false }]]),
        store,
        runtime,
        preGit: {
          botHomeKeys: new Set(),
          automationIndex: buildBotAutomationIndex(store),
          orchestrationSnapshot: { status: 'absent' },
          potentialBotIds: new Set([w])
        },
        anyRuleEnabled: true,
        anyGeneralRuleEnabled: true,
        hasRepoOverride: false,
        alreadyBackfilledIds: [],
        now: NOW
      })
    expect([await pick(withEveryRuleOff(rules)), await pick(rules)]).toEqual([[], [w]])

    await hc.backfill({ wait: true })
    expect(readPR).not.toHaveBeenCalled()
    await hc.backfill({ wait: true, worktreeIds: [w], includeClosedUnlinked: true })
    expect([readPR.mock.calls.length, held(NOW)]).toEqual([1, false])
    remote = 'open'
    now = NOW + HOST_PR_BACKFILL_TTL_MS + 1
    await hc.backfill({ wait: true, worktreeIds: [w], includeClosedUnlinked: true })
    expect(held(now)).toBe(true)
  })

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
    const e = (autos: never[], listAutomationRuns?: () => never[], unverified = false) => {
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
      e([auto], undefined).blockers,
      e([auto], () => [], badR.isAutomationStorageUnverified()).blockers,
      e([], () => [], badD.isAutomationStorageUnverified()).blockers
    ]).toEqual([['bot-work-active'], unv, unv, unv, unv])
  })

  it.each([
    ['merged', { headInDefaultBranch: true, companionMerged: true }],
    [
      'reached the coordinator branch',
      { headInDefaultBranch: false, headInCoordinatorBranch: true, companionMerged: false }
    ]
  ])('waits for the user of an open agent when only another repo %s', (_name, landed) => {
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds read botOwner and linkedPR.
      getWorktreeMeta: () => ({ linkedPR: null, botOwner }) as never
    })
    const qualifies = (hasSavedAgent: boolean, idleMs: number) =>
      evaluateBotWorkspaceEvidence({
        summary: mkSum('r1::/tmp/wt-multi', 'refs/heads/bot/multi'),
        repo,
        store,
        prCache: {},
        botHomeKeys: new Set(),
        input: {
          reasons: [],
          blockers: [],
          lastActivityAt: NOW - idleMs,
          git: {
            clean: true,
            upstreamAhead: 0,
            upstreamBehind: 0,
            checkedAt: NOW,
            merge: { ...landed, aheadOfDefault: 1, anchorUnchanged: true }
          }
        },
        automationIndex: buildBotAutomationIndex(store),
        orchestrationSnapshot: { status: 'absent' },
        botItemsHolds: { status: 'absent' },
        heldFileWorktreeIds: new Set(),
        isSharedFolderMember: false,
        hasSavedAgent,
        ownInstallationId: 'i1',
        now: NOW
      }).qualifiesForBotWorkspace
    const day = 24 * 60 * 60 * 1000
    expect([qualifies(true, day), qualifies(false, day), qualifies(true, 8 * day)]).toEqual([
      false,
      true,
      true
    ])
  })

  it('releases certified-exited stopped/abandoned worker terminals while preserving uncertified, shutdown-acknowledged, user_kept, user_owned, live, and retained succeeded rows', async () => {
    const noop = () => {}
    const onPtyExit = vi.fn()
    const pDeps = {
      runtime: { onPtyExit, markPtyLivenessUnverifiable: noop },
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
    const r = (id: string) => db.getWorkerTerminalResource(id)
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
      getExistingOrchestrationDb: () => db,
      getExactWorkerProviderSession: () => null,
      inspectTerminalProcessIncarnationLiveness: live
    } as never
    await sweepStoppedWorkerTerminals(sRt, () => false)
    expect(swept.map(rs)).toEqual(['released', 'retained', 'retained'])

    seed('tl', 'stopping', false)
    db.settleWorkerStop('d-tl')
    expect(db.getWorkerDispatch('d-tl')?.stage).toBe('released')

    const w = ['r1::/tmp/w-1', 'r1::/tmp/w-4', 'r1::/tmp/w-tl']
    const getOrchestrationDb = () => db
    const s = readBotOrchestrationSnapshot({ getOrchestrationDb, worktreeIds: w, bots: [] })
    expect(
      s.status === 'ok' && w.map((id) => s.byWorktreeId.get(id)?.hasActiveOrRetainedWorker)
    ).toEqual([false, false, false])
  })
})
