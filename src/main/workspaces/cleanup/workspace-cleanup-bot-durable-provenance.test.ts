import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { canonicalWorktreeIdentity } from '../../../shared/worktree/identity'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { WorkspaceBotOwner } from '../../../shared/worktree/types'
import type { BotItemsRemote } from '../../bots/items/bot-items-ops'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/items/bot-items-runtime'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import { savedLineageReader } from '../../persistence/loading-store/workspace-lineage/workspace-lineage-records'
import { peekWorktreeMetaForHost } from '../../persistence/loading-store/worktree-metadata/worktree-identity-metadata'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { retireSettledRun } from '../../runtime/orchestration/db/maintenance/settled-run-retirement'
import { retireSettledRunWithHolds } from '../../runtime/orchestration/db/maintenance/settled-run-retirement-holds'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence,
  isPotentialBotSummary
} from './scan/workspace-cleanup-bot-holds'
import { readBotOrchestrationSnapshot } from './scan/workspace-cleanup-bot-orchestration'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'

const [DAY, NOW, INST] = [86_400_000, 1_800_000_000_000, 'inst-local']
const LOCAL = LOCAL_EXECUTION_HOST_ID
const OLD = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const D8 = OLD + 8 * DAY
const CREATED: WorkspaceBotOwner = { installationId: INST, botId: 'bot-del', how: 'created' }
const HANDED: WorkspaceBotOwner = { installationId: INST, botId: 'bot-1', how: 'handed-over' }
const UNMATCHED = { action: 'keep', cause: 'no-rule-matched' }
const DEL = { action: 'delete', reason: 'bot-workspace' }
const keep = (cause: string, reason = 'bot-workspace') => ({ action: 'keep', cause, reason })
const [HOLD, PIN] = [keep('bot-work-active'), { action: 'keep', cause: 'pinned' }]
const fx = (id: string, extra?: Record<string, unknown>) =>
  JSON.stringify([{ kind: 'worktree', action: 'created_child', id, ...extra }])
const R: Repo = { id: 'repo-1', path: '/tmp/r', displayName: 'a', badgeColor: '#0', addedAt: 0 }
const closers: (() => void)[] = []
const openDb = () => {
  const db = new OrchestrationDb(':memory:')
  closers.push(() => db.close())
  return db
}
// Why: the scan's Git inherits this process's Git env (vitest setup already drops hook repo vars), so
// the fixture must too, or a GIT_CONFIG_GLOBAL autocrlf split leaves fresh checkouts dirty to the scan.
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', ...args], {
    cwd,
    encoding: 'utf8'
  }).trim()
function createWt(branch: string, commit = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bot-prov-')))
  closers.push(() => rmSync(root, { recursive: true, force: true }))
  const [repoPath, checkoutPath] = [join(root, 'repo'), join(root, 'wt')]
  execFileSync('git', ['init', '-b', 'main', repoPath])
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, 'add', '.')
  git(repoPath, 'commit', '-m', 'init')
  git(repoPath, 'worktree', 'add', '-b', branch, checkoutPath, 'main')
  // Why: the scan ids worktrees by Git's checkout spelling (C:/… under Git for Windows), not node:path's.
  const wtPath = git(checkoutPath, 'rev-parse', '--show-toplevel')
  if (commit) {
    writeFileSync(join(wtPath, 'f.txt'), 'bot\n')
    git(wtPath, 'add', 'f.txt')
    git(wtPath, 'commit', '-m', 'bot')
  }
  const repo: Repo = { ...R, path: repoPath }
  const id = composeWorktreeId(repo.id, wtPath)
  return { repo, wtPath, id, headOid: git(wtPath, 'rev-parse', 'HEAD') }
}
type Sum = RuntimeWorktreePsSummary
type Store = ReturnType<typeof partialRuntimeStore>
type Orch = ReturnType<typeof readBotOrchestrationSnapshot>
type Live = Parameters<typeof retireSettledRun>[2]
const BASE_SUM = {
  workspaceKind: 'git',
  repoId: 'repo-1',
  isMainWorktree: false,
  isPinned: false,
  isActive: false,
  isArchived: false,
  createdAt: OLD - 60_000,
  lastActivityAt: OLD,
  unverifiableTerminalCount: 0,
  agents: []
}
const mkSummary = (worktreeId: string, path: string, branch: string, extra?: Partial<Sum>) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies cleanup summary fields.
  ({ ...BASE_SUM, worktreeId, path, branch, ...extra }) as unknown as Sum
const mkMeta = (extra?: Partial<WorktreeMeta>): WorktreeMeta =>
  mergeWorktreeMetaForWrite(undefined, { lastActivityAt: OLD, ...extra })
const B_META = mkMeta({ botOwner: CREATED })
const BASE_PR: PRInfo = {
  number: 42,
  title: 'PR',
  state: 'merged',
  url: 'https://github.com/org/repo-1/pull/42',
  checksStatus: 'success',
  updatedAt: '',
  mergeable: 'UNKNOWN'
}
const prOf = (branch: string, extra?: Partial<PRInfo>) => ({
  [`repo-1::${branch}`]: { data: { ...BASE_PR, ...extra }, fetchedAt: NOW }
})
const manualEdge = (worktreeId: string) => ({
  worktreeId,
  worktreeInstanceId: 'w1',
  parentWorktreeId: 'repo-1::/tmp/human',
  parentWorktreeInstanceId: 'p1',
  origin: 'manual' as const,
  capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
  createdAt: 0
})
function openItems() {
  const items = BotItemsStore.open(':memory:')
  closers.push(() => items.dispose())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture only exercises activeCleanupHolds.
  const remote = { activeCleanupHolds: async (q) => items.activeCleanupHolds(q) } as BotItemsRemote
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture only exercises BotItemsHost reads.
  const deps = { db: { items: () => remote }, workRuntime: {} } as unknown as BotItemsHostDeps
  const host = new BotItemsHost(deps)
  host.store(false)
  return { items, host }
}
const BOT_ACTOR = { kind: 'bot' as const, botId: 'bot-1', chatId: 'c1' }
const addItem = (items: BotItemsStore, kind: 'pr' | 'dispatch', ref: string) =>
  items.add(
    {
      ownerBotId: 'bot-1',
      chatId: 'c1',
      source: { kind: 'home', title: 'H' },
      title: 'T',
      status: 'working',
      links: [{ kind, ref }]
    },
    BOT_ACTOR
  )
const closeAndMail = (items: BotItemsStore, uid: string) => {
  items.ownerStatus({ uids: [uid], to: 'done' }, { kind: 'owner' })
  items.owedMail(0).mails.forEach((m) => items.markMailSent(m.changes.map((c) => c.event.id)))
}
type PrCache = Record<string, { data: PRInfo; fetchedAt: number }>
const CLEAN_GIT = {
  checkedAt: NOW,
  clean: true,
  upstreamAhead: 0,
  upstreamBehind: 0,
  merge: { aheadOfDefault: 0, headInDefaultBranch: true }
}
const CLEAN_INPUT = { reasons: [], blockers: [], lastActivityAt: OLD, git: CLEAN_GIT }
const EMPTY_SET = new Set<string>()
const ABSENT = { status: 'absent' as const }
const evalBot = (store: Store, summary: Sum, prCache: PrCache = {}, orch: Orch = ABSENT) =>
  evaluateBotWorkspaceEvidence({
    summary,
    repo: R,
    store,
    input: CLEAN_INPUT,
    prCache,
    botHomeKeys: EMPTY_SET,
    automationIndex: buildBotAutomationIndex(store),
    orchestrationSnapshot: orch,
    botItemsHolds: ABSENT,
    heldFileWorktreeIds: EMPTY_SET,
    isSharedFolderMember: false,
    ownInstallationId: INST,
    now: NOW
  })

type PassOpts = {
  meta?: WorktreeMeta
  db?: OrchestrationDb | null
  now?: number
  lastActivityAt?: number
  instId?: string
  rules?: ReturnType<typeof getDefaultWorkspaceCleanupRules>
  prCache?: PrCache
  summaryExtra?: Partial<RuntimeWorktreePsSummary>
  hiddenParent?: 'manual' | 'handed-over' | 'remote'
  wtLineage?: Record<string, ReturnType<typeof manualEdge>>
  botItems?: BotItemsHost
  onBackfill?: (ids: readonly string[]) => void
}

async function runPass(wt: ReturnType<typeof createWt>, branch: string, a: PassOpts = {}) {
  const now = a.now ?? NOW
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [wt.repo],
    getBots: () => [],
    getWorktreeMeta: (id) => (id === wt.id ? a.meta : undefined),
    ...(a.hiddenParent
      ? {
          parts: {
            metadata: {
              savedLineageReader: () =>
                a.hiddenParent === 'remote'
                  ? savedLineageReader({
                      ...getDefaultPersistedState(wt.repo.path),
                      crossStoreLineageByChildKey: {
                        [`worktree:${wt.id}`]: {
                          childWorkspaceKey: `worktree:${wt.id}`,
                          childInstanceId: 'child',
                          parent: {
                            installationId: 'remote',
                            workspaceKey: 'folder:human',
                            instanceId: 'human'
                          },
                          origin: 'manual',
                          capture: { source: 'manual-action', confidence: 'explicit' },
                          createdAt: 1
                        }
                      }
                    })
                  : {
                      getCrossStoreWorkspaceLineage: () => undefined,
                      getWorktreeLineage: () => manualEdge(wt.id),
                      getAllWorktreeLineage: () =>
                        a.hiddenParent === 'manual' ? { [wt.id]: manualEdge(wt.id) } : {},
                      getWorkspaceLineage: () => undefined,
                      getAllWorkspaceLineage: () =>
                        a.hiddenParent === 'handed-over'
                          ? {
                              [`worktree:${wt.id}`]: {
                                childWorkspaceKey: `worktree:${wt.id}` as const,
                                parentWorkspaceKey: 'folder:bot' as const,
                                origin: 'orchestration' as const,
                                capture: {
                                  source: 'bot-hand-over' as const,
                                  confidence: 'explicit' as const
                                },
                                createdAt: 1
                              }
                            }
                          : {}
                    }
            }
          }
        }
      : {}),
    getAllWorktreeLineage: () => a.wtLineage ?? {},
    getGitHubCache: () => ({ pr: a.prCache ?? {}, issue: {} })
  })
  const { onBackfill } = a
  const backfill = onBackfill
    ? async (o?: { worktreeIds?: readonly string[] }) => onBackfill(o?.worktreeIds ?? [])
    : undefined
  const hostPRCache = backfill ? { record: () => {}, backfill } : undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies cleanup host methods.
  const runtime = {
    parts: {
      events: { clientEvents: { on: () => () => {} } },
      bots: { botItems: a.botItems },
      host: {
        readStoreInstallationId: async () => a.instId ?? INST
      },
      orchestration: { getExistingOrchestrationDb: () => a.db ?? null },
      commands: {
        hostPRCache,
        listHostPRCacheWorktrees: async () => ({ worktrees: [], repos: [] })
      },
      overview: {
        getWorktreePs: async () => ({
          truncated: false,
          worktrees: [mkSummary(wt.id, wt.wtPath, branch, a.summaryExtra)]
        })
      }
    }
  } as unknown as OrcaRuntimeService
  const [ws] = await collectWorkspaceCleanupWorkspaces({
    store,
    runtime,
    globalRules: a.rules ?? getDefaultWorkspaceCleanupRules(),
    now,
    readPairedFolderChildren: async () => ({ complete: true, children: [] })
  })
  const lastActivityAt = a.lastActivityAt ?? OLD
  return evaluateWorkspaceCleanup({ ...ws!.input, lastActivityAt }, ws!.policy, now)
}

afterEach(() => {
  for (const fn of closers.splice(0).toReversed()) {
    fn()
  }
})

describe('bot durable provenance, paired-server fail-closed, host-scoped meta, and terminal-less workers', () => {
  it('qualifies local pruned/deleted-bot and direct-create worktrees while enforcing all safety holds', async () => {
    const [wt, db] = [createWt('bot/pruned', true), openDb()]
    const merged = prOf('bot/pruned', { headSha: wt.headOid })
    const clientAuto: NonNullable<WorktreeMeta['automationProvenance']> = {
      kind: 'created-by-automation',
      origin: 'client',
      automationId: 'a1',
      automationRunId: 'r1',
      automationNameSnapshot: 'A',
      automationRunTitleSnapshot: 'R',
      executionTargetType: 'local',
      executionTargetId: LOCAL,
      projectId: 'repo-1',
      createdAt: OLD
    }
    const check = (o: PassOpts) => runPass(wt, 'refs/heads/bot/pruned', { db, meta: B_META, ...o })
    expect(await check({ now: OLD + 6 * DAY })).toEqual(UNMATCHED)
    expect(await check({ now: D8 })).toEqual(DEL)
    expect(await check({ prCache: merged })).toEqual(DEL)
    const handed = mkMeta({ botOwner: HANDED })
    expect(await check({ meta: handed, now: D8, prCache: merged })).toEqual(UNMATCHED)
    expect(await check({ now: D8, wtLineage: { [wt.id]: manualEdge(wt.id) } })).toEqual(UNMATCHED)
    expect(await check({ now: D8, hiddenParent: 'manual' })).toEqual(UNMATCHED)
    expect(await check({ now: D8, hiddenParent: 'handed-over' })).toEqual(UNMATCHED)
    expect(await check({ now: D8, hiddenParent: 'remote', prCache: merged })).toEqual(UNMATCHED)
    const autoMeta = mkMeta({ botOwner: CREATED, automationProvenance: clientAuto })
    expect(await check({ meta: autoMeta, now: D8 })).toEqual(keep('bot-storage-unverified'))

    const direct = createWt('bot/direct')
    const { items, host } = openItems()
    const backfilled: string[] = []
    const onBackfill = (ids: readonly string[]) => backfilled.push(...ids)
    const runD = (o?: PassOpts) =>
      runPass(direct, 'refs/heads/bot/direct', { meta: B_META, onBackfill, ...o })
    expect(await runD()).toEqual(DEL)
    expect(backfilled).toEqual([])
    expect(
      await runD({
        prCache: { 'repo-1::bot/direct': { data: { ...BASE_PR, state: 'open' }, fetchedAt: 0 } }
      })
    ).toEqual(keep('open-pr'))
    expect(backfilled).toContain(direct.id)
    expect(await runD({ lastActivityAt: NOW - 300_000 })).toEqual(keep('recently-active'))
    expect(await runD({ summaryExtra: { isPinned: true } })).toEqual(PIN)
    expect(await runD({ prCache: prOf('bot/direct', { state: 'open' }) })).toEqual(keep('open-pr'))
    addItem(items, 'pr', 'org/repo-1#42')
    expect(await runD({ botItems: host, prCache: prOf('bot/direct') })).toEqual(HOLD)
    writeFileSync(join(direct.wtPath, 'wip.txt'), 'wip\n')
    expect(await runD()).toEqual(UNMATCHED)
  })

  it('fails closed for foreign-installation botOwner on paired servers while enforcing remote holds', async () => {
    const [wt, db] = [createWt('bot/remote', true), openDb()]
    const fMeta = mkMeta({ botOwner: { ...CREATED, installationId: 'remote-home' } })
    const mRules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }
    const inact = { enabled: true, afterDays: 1, action: 'delete' as const }
    const iRules = { ...mRules, inactive: inact }
    const merged = prOf('bot/remote', { headSha: wt.headOid })
    const open = prOf('bot/remote', { state: 'open', headSha: wt.headOid })
    const onOrcad = (o?: PassOpts) =>
      runPass(wt, 'refs/heads/bot/remote', { meta: fMeta, instId: 'orcad-inst', db, ...o })

    const insAtt = `INSERT INTO remote_dispatch_attachments(dispatch_id,task_id,home_peer_fingerprint,runtime_epoch,state,stage,worktree_id,terminal_handle) VALUES('rd1','rt1','fp','ep','ready','ready',?,'tr1')`
    const insRes = `INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state) VALUES('rr1','rd1','rd1',?,'tr1','owned','retained')`
    db.db.prepare(insAtt).run(wt.id)
    db.db.prepare(insRes).run(wt.id)
    const mHold = keep('bot-work-active', 'merged')
    const steps = [
      '',
      `UPDATE remote_dispatch_attachments SET state='succeeded'; UPDATE worker_terminal_resources SET ownership_state='released',release_state='released'; INSERT INTO remote_questions(message_id,dispatch_id,status) VALUES('rq1','rd1','pending');`,
      `UPDATE remote_questions SET status='answered'; INSERT INTO federation_relay_items(dispatch_id,direction,sequence,message_id,kind,payload,byte_count) VALUES('rd1','to_home',1,'rel1','worker_done','{}',2);`
    ]
    for (const sql of steps) {
      if (sql) {
        db.db.exec(sql)
      }
      expect(await onOrcad({ rules: mRules, prCache: merged })).toEqual(mHold)
    }
    db.db.exec(`UPDATE federation_relay_items SET acked_at=datetime('now');`)
    const openHold = keep('open-pr', 'inactive')
    expect(await onOrcad({ rules: iRules, prCache: open, now: OLD + 2 * DAY })).toEqual(openHold)
    expect(await onOrcad({ prCache: merged })).toEqual(UNMATCHED)
    const clearSql = `DELETE FROM federation_relay_items; DELETE FROM remote_questions; DELETE FROM worker_terminal_resources; DELETE FROM remote_dispatch_attachments;`
    db.db.exec(clearSql)
    expect(await onOrcad({ prCache: merged, now: D8 })).toEqual(UNMATCHED)
  })

  it('isolates host meta, excludes federated_dispatches, clears stale botOwner, and enforces ancestor manual-reparent + atomic retirement holds', async () => {
    const wtId = 'repo-1::/tmp/shared-twin'
    const summary = mkSummary(wtId, '/tmp/shared-twin', 'refs/heads/feat/twin')
    const evalTwin = (localMeta: WorktreeMeta, remoteMeta: WorktreeMeta, prCache?: PrCache) => {
      const state = getDefaultPersistedState(R.path)
      const idRef = { worktreeId: wtId, executionHostId: LOCAL, instanceId: 'l-1' } as const
      const k = canonicalWorktreeIdentity(idRef)
      state.worktreeMeta[wtId] = { ...remoteMeta, hostId: 'ssh:box', instanceId: 'r-1' }
      state.worktreeMetaByIdentity = { [k]: { ...localMeta, hostId: LOCAL, instanceId: 'l-1' } }
      state.worktreeIdentityAliases = { [composeWorktreeHostIdentity(LOCAL, wtId)]: [k] }
      const store = partialRuntimeStore({
        getRepos: () => [R],
        getWorktreeMeta: (id) => state.worktreeMeta[id],
        peekWorktreeMetaForHost: (id, h) => peekWorktreeMetaForHost({ state }, id, h)
      })
      const potential = isPotentialBotSummary({
        summary,
        store,
        botHomeKeys: EMPTY_SET,
        automationIndex: buildBotAutomationIndex(store),
        orchestrationByWorktreeId: null,
        orchestrationUnverified: false,
        ownInstallationId: INST
      })
      const ev = evalBot(store, summary, prCache)
      return [potential, ev.blockers.includes('open-pr'), ev.qualifiesForBotWorkspace]
    }
    const pr99 = (state: 'open' | 'merged') => prOf('feat/twin', { number: 99, state })
    const lBot = mkMeta({ botOwner: CREATED, linkedPR: 99 })
    expect(evalTwin(mkMeta(), B_META)).toEqual([false, false, false])
    expect(evalTwin(lBot, mkMeta(), pr99('open'))).toEqual([true, true, true])
    expect(evalTwin(lBot, mkMeta(), pr99('merged'))).toEqual([true, false, true])

    const cli = { kind: 'created-by-cli' as const, createdAt: OLD }
    const prev = mkMeta({ instanceId: 'bot-i1', botOwner: CREATED, cliProvenance: cli })
    const mWrite = (patch: Partial<WorktreeMeta>, instanceId: string) =>
      mergeWorktreeMetaForWrite(prev, patch, { instanceId, hostId: LOCAL })
    expect(mWrite({ comment: 'x' }, 'bot-i1').botOwner).toEqual(CREATED)
    const next = mWrite({ displayName: 'h' }, 'human-i2')
    expect([next.botOwner, next.cliProvenance]).toEqual([undefined, undefined])

    const db = openDb()
    const [wtFx, wtLeg, wtSsh] = ['repo-1::/tmp/fx', 'repo-1::/tmp/leg', 'repo-1::/tmp/ssh']
    const fxAt = Date.parse('2026-10-01T00:00:00Z')
    db.db.exec(
      `INSERT INTO runs(id,objective) VALUES('rf','b'),('rfail','b'); INSERT INTO dispatch_contexts(id,run_id,task_id,status,origin_ref,created_at,completed_at,host_scope) VALUES('df','rf','tf','completed','bot-item:1','2026-10-01 00:00:00','2026-10-01 00:00:05',NULL),('dfx','rfail','t1','failed','bot-item:1','2026-10-01 00:00:00','2026-10-01 00:00:05',NULL),('dleg','rfail','t2','failed','bot-item:2','2026-10-02 00:00:00','2026-10-02 00:00:08',NULL),('dssh','rfail','t3','failed','bot-item:3','2026-10-03 00:00:00','2026-10-03 00:00:05','{"kind":"ssh","targetId":"b"}'); INSERT INTO federated_dispatches(dispatch_id,environment_id,environment_name,peer_fingerprint) VALUES('df','e1','orcad','fp');`
    )
    const insWd = `INSERT INTO worker_dispatches(dispatch_id,state,stage,worktree_id,effects,created_at) VALUES('df','succeeded','released',?,?,'2026-10-01 00:00:00'),('dfx','failed','worktree_created',?,?,'2026-10-01 00:00:00'),('dleg','failed','released',?,?,'2026-10-02 00:00:00'),('dssh','failed','released',?,?,'2026-10-03 00:00:00')`
    const fedFx = fx(wtId, { createdAt: OLD, hostScope: '{"kind":"local","hostId":"local"}' })
    const [fFx, fLeg, fSsh] = [fx(wtFx, { createdAt: fxAt }), fx(wtLeg), fx(wtSsh)]
    db.db.prepare(insWd).run(wtId, fedFx, wtFx, fFx, wtLeg, fLeg, wtSsh, fSsh)
    const worktreeIds = [wtId, wtFx, wtLeg, wtSsh]
    const getOrchestrationDb = () => db
    const snap = () =>
      readBotOrchestrationSnapshot({ getOrchestrationDb, worktreeIds, bots: [], records: null })
    const s1 = snap()
    expect(s1.status).toBe('ok')
    const m1 = s1.status === 'ok' ? s1.byWorktreeId : new Map()
    const pick = (r: ReturnType<typeof m1.get>) => [
      r?.createdWorkerStartedAt,
      r?.botOwnedDispatch,
      r?.hasActiveOrRetainedWorker,
      r?.settled
    ]
    expect(m1.get(wtId)).toBeUndefined()
    expect(pick(m1.get(wtFx))).toEqual([fxAt, true, true, false])
    const legAt = Date.parse('2026-10-02T00:00:08Z')
    expect(pick(m1.get(wtLeg))).toEqual([legAt, true, false, true])
    expect(m1.get(wtSsh)?.createdWorkerStartedAt).toBeNull()
    db.db.exec(`UPDATE worker_dispatches SET stage='released' WHERE dispatch_id='dfx';`)
    const s2 = snap()
    expect(s2.status === 'ok' && s2.byWorktreeId.get(wtFx)?.settled).toBe(true)
    const rStore = partialRuntimeStore({
      getRepos: () => [R],
      getAllWorktreeLineage: () => ({ [wtFx]: manualEdge(wtFx) })
    })
    const fxSum = mkSummary(wtFx, '/tmp/fx', 'refs/heads/bot/fx', { createdAt: fxAt })
    const cExtra = { createdAt: fxAt, parentWorktreeId: wtFx }
    const childSum = mkSummary(wtLeg, '/tmp/leg', 'refs/heads/bot/leg', cExtra)
    expect(evalBot(rStore, fxSum, {}, s2).qualifiesForBotWorkspace).toBe(false)
    expect(evalBot(rStore, childSum, {}, s2).qualifiesForBotWorkspace).toBe(false)

    // Paged post-scan hold checks (<=64/page), atomic dispatch teardown, error isolation, and revision revalidation.
    const wtHeld = createWt('bot/item-held')
    const { items, host } = openItems()
    const ts = '2020-01-01 00:00:00'
    const cnt = (q: string) => Number(db.db.prepare(`SELECT COUNT(*) AS n FROM ${q}`).get()?.n ?? 0)
    db.db.exec(
      `INSERT INTO runs(id,objective,created_at,updated_at) VALUES('ractive','b','${ts}','${ts}'),('rheld','b','${ts}','${ts}'); INSERT INTO question_threads(message_id,run_id,dispatch_id,asker_handle,status,created_at,answered_at) VALUES('q1','rheld','dheld','h','answered','${ts}','${ts}'); INSERT INTO dispatch_contexts(id,run_id,task_id,status,created_at,completed_at) VALUES('dactive','ractive','ta','dispatched','${ts}',NULL);`
    )
    const insPad = db.db.prepare(
      `INSERT INTO dispatch_contexts(id,run_id,task_id,status,created_at,completed_at) VALUES(?,'rheld',?,'completed','${ts}','${ts}')`
    )
    Array.from({ length: 65 }, (_, i) => insPad.run(`dpad-${i}`, `tpad-${i}`))
    db.db.exec(
      `INSERT INTO dispatch_contexts(id,run_id,task_id,status,origin_ref,created_at,completed_at) VALUES('dheld','rheld','th','completed','bot-item:h','${ts}','${ts}'); INSERT INTO federated_dispatches(dispatch_id,environment_id,environment_name,peer_fingerprint,created_at,updated_at) VALUES('dpad-0','e1','orcad','fp','${ts}','${ts}');`
    )
    const insHeld = `INSERT INTO worker_dispatches(dispatch_id,state,stage,worktree_id,effects,created_at,updated_at) VALUES('dheld','succeeded','released',?,?,'${ts}','${ts}')`
    db.db.prepare(insHeld).run(wtHeld.id, fx(wtHeld.id))
    let [rev, failHold] = [1, false]
    const [batches, none]: [number[], string[]] = [[], []]
    const isStopped = () => false
    const liveness = { isLiveHandle: isStopped, isLivePane: isStopped, waitedMailboxes: () => none }
    const holds = {
      writeRevision: () => rev,
      readHeldDispatches: async (dispatches: readonly string[]) => {
        if (failHold) {
          throw new Error('hold-read-boom')
        }
        batches.push(dispatches.length)
        const h = items.activeCleanupHolds({ dispatches, prs: none, automations: none })
        return new Set(h.dispatches)
      }
    }
    const retire = (runId: string, when?: () => boolean, onHit?: () => void) => {
      let fired = false
      const slice = async <T>(fn: () => T) => {
        if (!fired && when?.()) {
          fired = true
          onHit?.()
        }
        return fn()
      }
      const startSteps = (l: Live) => retireSettledRun(db, runId, l)
      return retireSettledRunWithHolds({ db, runId, liveness, startSteps, holds, slice, isStopped })
    }
    expect(await retire('ractive')).toBe('skipped')
    expect(batches).toEqual([])
    const item = addItem(items, 'dispatch', 'dheld')
    expect(await retire('rheld')).toBe('skipped')
    expect(batches).toEqual([64, 2])
    const heldOpts = { meta: B_META, db, botItems: host }
    const evalHeld = () => runPass(wtHeld, 'refs/heads/bot/item-held', heldOpts)
    expect(await evalHeld()).toEqual(HOLD)
    items.ownerStatus({ uids: [item.uid], to: 'done' }, { kind: 'owner' })
    expect(await retire('rheld')).toBe('skipped')
    closeAndMail(items, item.uid)
    let reheld: ReturnType<typeof addItem> | undefined
    const addMid = () => {
      reheld = addItem(items, 'dispatch', 'dheld')
      rev++
    }
    expect(
      await retire('rheld', () => cnt("question_threads WHERE message_id='q1'") === 0, addMid)
    ).toBe('skipped')
    const afterMid = [
      cnt("question_threads WHERE message_id='q1'"),
      cnt("worker_dispatches WHERE dispatch_id='dheld'"),
      cnt("federated_dispatches WHERE dispatch_id='dpad-0'"),
      cnt("dispatch_contexts WHERE id='dheld'")
    ]
    expect(afterMid).toEqual([0, 1, 1, 1])
    expect(await evalHeld()).toEqual(HOLD)
    closeAndMail(items, reheld!.uid)
    failHold = true
    expect(await retire('rheld')).toBe('skipped')
    expect(cnt('temp.run_retirement_tracked')).toBe(0)
    failHold = false
    const midDispatches = () => cnt("dispatch_contexts WHERE run_id='rheld'") < 66
    expect(await retire('rheld', midDispatches, () => rev++)).toBe('retired')
    expect(await evalHeld()).toEqual(DEL)
  })
})
