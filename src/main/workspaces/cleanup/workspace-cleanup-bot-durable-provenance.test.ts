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
  WORKSPACE_CLEANUP_RULE_GRACE_MS,
  type WorkspaceCleanupEvaluationInput
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { canonicalWorktreeIdentity } from '../../../shared/worktree/identity'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { WorkspaceBotOwner } from '../../../shared/worktree/types'
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/bot-items-runtime'
import { BotItemsStore } from '../../bots/bot-items-store'
import { peekWorktreeMetaForHost } from '../../persistence/loading-store/worktree-metadata/worktree-identity-metadata'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import {
  partialRuntimeStore,
  type PartialRuntimeStore
} from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { deleteRetiredRun } from '../../runtime/orchestration/db/maintenance/settled-run-retirement'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence,
  isPotentialBotSummary
} from './workspace-cleanup-bot-holds'
import { readBotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000
const OLD = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const INST = 'inst-local'
const CREATED: WorkspaceBotOwner = { installationId: INST, botId: 'bot-del', how: 'created' }
const HANDED: WorkspaceBotOwner = { installationId: INST, botId: 'bot-1', how: 'handed-over' }
const UNMATCHED = { action: 'keep', cause: 'no-rule-matched' }
const DEL_BOT = { action: 'delete', reason: 'bot-workspace' }
const keepBot = (cause: string) => ({ action: 'keep', cause, reason: 'bot-workspace' })
const fx = (id: string, extra?: Record<string, unknown>) =>
  JSON.stringify([{ kind: 'worktree', action: 'created_child', id, ...extra }])
const REPO: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0
}
const ENV: NodeJS.ProcessEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
)
const tempDirs: string[] = []
const closers: (() => void)[] = []

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', ...args], {
    cwd,
    encoding: 'utf8',
    env: ENV
  }).trim()

function createWt(branch: string, commitFeature = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bot-prov-')))
  tempDirs.push(root)
  const [repoPath, wtPath] = [join(root, 'repo'), join(root, 'wt')]
  execFileSync('git', ['init', '-b', 'main', repoPath], { env: ENV })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, 'add', '.')
  git(repoPath, 'commit', '-m', 'init')
  git(repoPath, 'worktree', 'add', '-b', branch, wtPath, 'main')
  if (commitFeature) {
    writeFileSync(join(wtPath, 'f.txt'), 'bot\n')
    git(wtPath, 'add', 'f.txt')
    git(wtPath, 'commit', '-m', 'bot')
  }
  const repo: Repo = { ...REPO, path: repoPath }
  return { repo, wtPath, id: `${repo.id}::${wtPath}`, headOid: git(wtPath, 'rev-parse', 'HEAD') }
}

const mkSummary = (
  id: string,
  path: string,
  branch: string,
  extra: Partial<RuntimeWorktreePsSummary> = {}
) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies cleanup summary fields.
  ({
    workspaceKind: 'git',
    worktreeId: id,
    repoId: 'repo-1',
    path,
    displayName: 'wt',
    branch,
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    createdAt: OLD - 60_000,
    lastActivityAt: OLD,
    unverifiableTerminalCount: 0,
    agents: [],
    ...extra
  }) as unknown as RuntimeWorktreePsSummary

const mkMeta = (extra: Partial<WorktreeMeta> = {}): WorktreeMeta => ({
  displayName: 'wt',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: OLD,
  ...extra
})

const mkPR = (extra: Partial<PRInfo> = {}): PRInfo => ({
  number: 42,
  title: 'PR',
  state: 'merged',
  url: 'https://github.com/org/repo-1/pull/42',
  checksStatus: 'success',
  updatedAt: '',
  mergeable: 'UNKNOWN',
  ...extra
})

function mkItemsHost(items: BotItemsStore): BotItemsHost {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture only exercises BotItemsHost reads.
  const host = new BotItemsHost({
    db: {
      items: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup only calls activeCleanupHolds.
        ({ activeCleanupHolds: async (q) => items.activeCleanupHolds(q) }) as BotItemsRemote
    },
    workRuntime: {}
  } as unknown as BotItemsHostDeps)
  host.store(false)
  return host
}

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
    { kind: 'bot', botId: 'bot-1', chatId: 'c1' }
  )

async function runPass(args: {
  wt: ReturnType<typeof createWt>
  branch: string
  meta?: WorktreeMeta
  db?: OrchestrationDb | null
  now?: number
  lastActivityAt?: number
  instId?: string
  rules?: ReturnType<typeof getDefaultWorkspaceCleanupRules>
  prCache?: Record<string, { data: PRInfo; fetchedAt: number }>
  summaryExtra?: Partial<RuntimeWorktreePsSummary>
  wtLineage?: ReturnType<NonNullable<PartialRuntimeStore['getAllWorktreeLineage']>>
  botItems?: BotItemsHost
  onBackfill?: (ids: readonly string[]) => void
}) {
  const now = args.now ?? NOW
  const store = partialRuntimeStore({
    getRepos: () => [args.wt.repo],
    getBots: () => [],
    getWorktreeMeta: (id) => (id === args.wt.id ? args.meta : undefined),
    getAllWorktreeLineage: () => args.wtLineage ?? {},
    getGitHubCache: () => ({ pr: args.prCache ?? {}, issue: {} })
  })
  const [ws] = await collectWorkspaceCleanupWorkspaces({
    store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies cleanup host methods.
    runtime: {
      readStoreInstallationId: async () => args.instId ?? INST,
      getWorktreePs: async () => ({
        truncated: false,
        worktrees: [mkSummary(args.wt.id, args.wt.wtPath, args.branch, args.summaryExtra)]
      }),
      getExistingOrchestrationDb: () => args.db ?? null,
      ...(args.botItems ? { botItems: args.botItems } : {}),
      ...(args.onBackfill
        ? {
            hostPRCache: {
              record: () => {},
              backfill: async (o?: { worktreeIds?: readonly string[] }) =>
                args.onBackfill?.(o?.worktreeIds ?? [])
            }
          }
        : {})
    } as unknown as OrcaRuntimeService,
    globalRules: args.rules ?? getDefaultWorkspaceCleanupRules(),
    now,
    readPairedFolderChildren: async () => ({ complete: true, children: [] })
  })
  return evaluateWorkspaceCleanup(
    { ...ws!.input, lastActivityAt: args.lastActivityAt ?? OLD },
    ws!.policy,
    now
  )
}

afterEach(() => {
  while (closers.length) {
    closers.pop()!()
  }
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('bot durable provenance, paired-server fail-closed, host-scoped meta, and terminal-less workers', () => {
  it('qualifies local pruned/deleted-bot worktrees via botOwner while blocking handed-over, client-automation, and manual reparents', async () => {
    const wt = createWt('bot/pruned', true)
    const db = new OrchestrationDb(':memory:')
    closers.push(() => db.close())
    const merged = { 'repo-1::bot/pruned': { data: mkPR({ headSha: wt.headOid }), fetchedAt: NOW } }
    const check = (
      meta: WorktreeMeta,
      now: number,
      extra: Partial<Parameters<typeof runPass>[0]> = {}
    ) => runPass({ wt, branch: 'refs/heads/bot/pruned', meta, db, now, ...extra })

    expect(await check(mkMeta({ botOwner: CREATED }), OLD + 6 * DAY_MS)).toEqual(UNMATCHED)
    expect(await check(mkMeta({ botOwner: CREATED }), OLD + 8 * DAY_MS)).toEqual(DEL_BOT)
    expect(await check(mkMeta({ botOwner: CREATED }), NOW, { prCache: merged })).toEqual(DEL_BOT)
    expect(
      await check(mkMeta({ botOwner: HANDED }), OLD + 8 * DAY_MS, { prCache: merged })
    ).toEqual(UNMATCHED)
    const manualEdge = {
      worktreeId: wt.id,
      worktreeInstanceId: 'w1',
      parentWorktreeId: 'repo-1::/tmp/human',
      parentWorktreeInstanceId: 'p1',
      origin: 'manual' as const,
      capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
      createdAt: 0
    }
    expect(
      await check(mkMeta({ botOwner: CREATED }), OLD + 8 * DAY_MS, {
        wtLineage: { [wt.id]: manualEdge }
      })
    ).toEqual(UNMATCHED)
    const clientAuto = {
      kind: 'created-by-automation' as const,
      origin: 'client' as const,
      automationId: 'a1',
      automationRunId: 'r1',
      automationNameSnapshot: 'A',
      automationRunTitleSnapshot: 'R',
      executionTargetType: 'local' as const,
      executionTargetId: LOCAL_EXECUTION_HOST_ID,
      projectId: 'repo-1',
      createdAt: OLD
    }
    expect(
      await check(mkMeta({ botOwner: CREATED, automationProvenance: clientAuto }), OLD + 8 * DAY_MS)
    ).toEqual(keepBot('bot-storage-unverified'))
  })

  it('admits direct local bot creates into bot-only PR backfill and enforces open-pr, bot-items, dirty, pinned, and 1h grace holds', async () => {
    const wt = createWt('bot/direct')
    const items = BotItemsStore.open(':memory:')
    closers.push(() => items.dispose())
    const itemHost = mkItemsHost(items)
    const backfilled: string[] = []
    const run = (extra: Partial<Parameters<typeof runPass>[0]> = {}) =>
      runPass({
        wt,
        branch: 'refs/heads/bot/direct',
        meta: mkMeta({ botOwner: CREATED }),
        onBackfill: (ids) => backfilled.push(...ids),
        ...extra
      })

    expect(await run()).toEqual(DEL_BOT)
    expect(backfilled).toContain(wt.id)
    expect(await run({ lastActivityAt: NOW - 5 * 60_000 })).toEqual(keepBot('recently-active'))
    expect(await run({ summaryExtra: { isPinned: true } })).toEqual({
      action: 'keep',
      cause: 'pinned'
    })
    expect(
      await run({
        prCache: { 'repo-1::bot/direct': { data: mkPR({ state: 'open' }), fetchedAt: NOW } }
      })
    ).toEqual(keepBot('open-pr'))
    addItem(items, 'pr', 'org/repo-1#42')
    expect(
      await run({
        botItems: itemHost,
        prCache: { 'repo-1::bot/direct': { data: mkPR(), fetchedAt: NOW } }
      })
    ).toEqual(keepBot('bot-work-active'))
    writeFileSync(join(wt.wtPath, 'wip.txt'), 'wip\n')
    expect(await run()).toEqual(UNMATCHED)
  })

  it('fails closed for foreign-installation botOwner on paired servers while enforcing remote orchestration and open-pr holds', async () => {
    const wt = createWt('bot/remote', true)
    const db = new OrchestrationDb(':memory:')
    closers.push(() => db.close())
    const foreign: WorkspaceBotOwner = {
      installationId: 'remote-home',
      botId: 'rbot-1',
      how: 'created'
    }
    const mergedRules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }
    const merged = { 'repo-1::bot/remote': { data: mkPR({ headSha: wt.headOid }), fetchedAt: NOW } }
    const open = {
      'repo-1::bot/remote': { data: mkPR({ state: 'open', headSha: wt.headOid }), fetchedAt: NOW }
    }
    const onOrcad = (extra: Partial<Parameters<typeof runPass>[0]> = {}) =>
      runPass({
        wt,
        branch: 'refs/heads/bot/remote',
        meta: mkMeta({ botOwner: foreign }),
        instId: 'orcad-inst',
        db,
        ...extra
      })

    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments(dispatch_id,task_id,home_peer_fingerprint,runtime_epoch,state,stage,worktree_id,terminal_handle) VALUES('rd1','rt1','fp','ep','ready','ready',?,'tr1')`
      )
      .run(wt.id)
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state) VALUES('rr1','rd1','rd1',?,'tr1','owned','retained')`
      )
      .run(wt.id)
    const heldMerged = { action: 'keep', cause: 'bot-work-active', reason: 'merged' }
    expect(await onOrcad({ rules: mergedRules, prCache: merged })).toEqual(heldMerged)
    db.db.exec(
      `UPDATE remote_dispatch_attachments SET state='succeeded'; UPDATE worker_terminal_resources SET ownership_state='released',release_state='released'; INSERT INTO remote_questions(message_id,dispatch_id,status) VALUES('rq1','rd1','pending');`
    )
    expect(await onOrcad({ rules: mergedRules, prCache: merged })).toEqual(heldMerged)
    db.db.exec(
      `UPDATE remote_questions SET status='answered'; INSERT INTO federation_relay_items(dispatch_id,direction,sequence,message_id,kind,payload,byte_count) VALUES('rd1','to_home',1,'rel1','worker_done','{}',2);`
    )
    expect(await onOrcad({ rules: mergedRules, prCache: merged })).toEqual(heldMerged)
    db.db.exec(`UPDATE federation_relay_items SET acked_at=datetime('now');`)
    const inactiveRules = {
      ...mergedRules,
      inactive: { enabled: true, afterDays: 1, action: 'delete' as const }
    }
    expect(await onOrcad({ rules: inactiveRules, prCache: open, now: OLD + 2 * DAY_MS })).toEqual({
      action: 'keep',
      cause: 'open-pr',
      reason: 'inactive'
    })
    expect(await onOrcad({ prCache: merged })).toEqual(UNMATCHED)
    db.db.exec(
      `DELETE FROM federation_relay_items; DELETE FROM remote_questions; DELETE FROM worker_terminal_resources; DELETE FROM remote_dispatch_attachments;`
    )
    expect(await onOrcad({ prCache: merged, now: OLD + 8 * DAY_MS })).toEqual(UNMATCHED)
  })

  it('isolates same-ID host metadata and excludes federated_dispatches from local bot provenance', () => {
    const wtId = 'repo-1::/tmp/shared-twin'
    const summary = mkSummary(wtId, '/tmp/shared-twin', 'refs/heads/feat/twin')
    const baseInput: WorkspaceCleanupEvaluationInput = {
      reasons: [],
      blockers: [],
      lastActivityAt: OLD,
      git: {
        checkedAt: NOW,
        clean: true,
        upstreamAhead: 0,
        upstreamBehind: 0,
        merge: { aheadOfDefault: 0, headInDefaultBranch: true }
      }
    }
    const evalTwin = (
      localMeta: WorktreeMeta,
      remoteMeta: WorktreeMeta,
      prCache: Record<string, { data: PRInfo; fetchedAt: number }> = {}
    ) => {
      const state = getDefaultPersistedState(REPO.path)
      const localKey = canonicalWorktreeIdentity({
        worktreeId: wtId,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        instanceId: 'l-1'
      })
      state.worktreeMeta[wtId] = { ...remoteMeta, hostId: 'ssh:box', instanceId: 'r-1' }
      state.worktreeMetaByIdentity = {
        [localKey]: { ...localMeta, hostId: LOCAL_EXECUTION_HOST_ID, instanceId: 'l-1' }
      }
      state.worktreeIdentityAliases = {
        [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, wtId)]: [localKey]
      }
      const holder = { state }
      const store = partialRuntimeStore({
        getRepos: () => [REPO],
        getWorktreeMeta: (id) => state.worktreeMeta[id],
        peekWorktreeMetaForHost: (id, h) => peekWorktreeMetaForHost(holder, id, h)
      })
      const automationIndex = buildBotAutomationIndex(store)
      const shared = {
        summary,
        store,
        botHomeKeys: new Set<string>(),
        automationIndex,
        ownInstallationId: INST
      }
      return {
        potential: isPotentialBotSummary({
          ...shared,
          orchestrationByWorktreeId: null,
          orchestrationUnverified: false
        }),
        ev: evaluateBotWorkspaceEvidence({
          ...shared,
          repo: REPO,
          input: baseInput,
          prCache,
          orchestrationSnapshot: { status: 'absent' },
          botItemsHolds: { status: 'absent' },
          heldFileWorktreeIds: new Set(),
          isSharedFolderMember: false,
          now: NOW
        })
      }
    }

    const human = evalTwin(mkMeta(), mkMeta({ botOwner: CREATED }))
    expect([human.potential, human.ev.qualifiesForBotWorkspace]).toEqual([false, false])
    const open = evalTwin(mkMeta({ botOwner: CREATED, linkedPR: 99 }), mkMeta(), {
      'repo-1::feat/twin': { data: mkPR({ number: 99, state: 'open' }), fetchedAt: NOW }
    })
    expect([open.potential, open.ev.blockers.includes('open-pr')]).toEqual([true, true])
    const merged = evalTwin(mkMeta({ botOwner: CREATED, linkedPR: 99 }), mkMeta(), {
      'repo-1::feat/twin': { data: mkPR({ number: 99, state: 'merged' }), fetchedAt: NOW }
    })
    expect([merged.ev.blockers.includes('open-pr'), merged.ev.qualifiesForBotWorkspace]).toEqual([
      false,
      true
    ])

    const db = new OrchestrationDb(':memory:')
    closers.push(() => db.close())
    db.db.exec(
      `INSERT INTO runs(id,objective) VALUES('rf','b'); INSERT INTO dispatch_contexts(id,run_id,task_id,status,origin_ref) VALUES('df','rf','tf','completed','bot-item:1'); INSERT INTO federated_dispatches(dispatch_id,environment_id,environment_name,peer_fingerprint) VALUES('df','e1','orcad','fp');`
    )
    db.db
      .prepare(
        `INSERT INTO worker_dispatches(dispatch_id,state,stage,worktree_id,effects) VALUES('df','succeeded','released',?,?)`
      )
      .run(wtId, fx(wtId, { createdAt: OLD, hostScope: '{"kind":"local","hostId":"local"}' }))
    const snap = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => db,
      worktreeIds: [wtId],
      bots: [],
      records: null
    })
    expect(snap.status === 'ok' && snap.byWorktreeId.get(wtId)).toBeUndefined()
  })

  it('clears stale botOwner on instance rotation, falls back for terminal-less failures, and preserves bot-item dispatch holds across Run retirement', async () => {
    const prev = mkMeta({
      instanceId: 'bot-i1',
      botOwner: CREATED,
      cliProvenance: { kind: 'created-by-cli', createdAt: OLD }
    })
    const same = mergeWorktreeMetaForWrite(
      prev,
      { comment: 'x' },
      { instanceId: 'bot-i1', hostId: LOCAL_EXECUTION_HOST_ID }
    )
    const replaced = mergeWorktreeMetaForWrite(
      prev,
      { displayName: 'h' },
      { instanceId: 'human-i2', hostId: LOCAL_EXECUTION_HOST_ID }
    )
    expect([same.botOwner, replaced.botOwner, replaced.cliProvenance]).toEqual([
      CREATED,
      undefined,
      undefined
    ])

    const db = new OrchestrationDb(':memory:')
    closers.push(() => db.close())
    const [wtFx, wtLeg, wtSsh] = ['repo-1::/tmp/fx', 'repo-1::/tmp/leg', 'repo-1::/tmp/ssh']
    const fxAt = Date.parse('2026-10-01T00:00:00Z')
    db.db.exec(
      `INSERT INTO runs(id,objective) VALUES('rfail','b'); INSERT INTO dispatch_contexts(id,run_id,task_id,status,origin_ref,created_at,completed_at,host_scope) VALUES('dfx','rfail','t1','failed','bot-item:1','2026-10-01 00:00:00','2026-10-01 00:00:05',NULL),('dleg','rfail','t2','failed','bot-item:2','2026-10-02 00:00:00','2026-10-02 00:00:08',NULL),('dssh','rfail','t3','failed','bot-item:3','2026-10-03 00:00:00','2026-10-03 00:00:05','{"kind":"ssh","targetId":"b"}');`
    )
    db.db
      .prepare(
        `INSERT INTO worker_dispatches(dispatch_id,state,stage,worktree_id,effects,created_at) VALUES('dfx','failed','worktree_created',?,?,'2026-10-01 00:00:00'),('dleg','failed','released',?,?,'2026-10-02 00:00:00'),('dssh','failed','released',?,?,'2026-10-03 00:00:00')`
      )
      .run(wtFx, fx(wtFx, { createdAt: fxAt }), wtLeg, fx(wtLeg), wtSsh, fx(wtSsh))
    const snap = () =>
      readBotOrchestrationSnapshot({
        getOrchestrationDb: () => db,
        worktreeIds: [wtFx, wtLeg, wtSsh],
        bots: [],
        records: null
      })
    const s1 = snap()
    expect(s1.status === 'ok' && s1.byWorktreeId.get(wtFx)).toMatchObject({
      createdWorkerStartedAt: fxAt,
      botOwnedDispatch: true,
      hasActiveOrRetainedWorker: true,
      settled: false
    })
    expect(s1.status === 'ok' && s1.byWorktreeId.get(wtLeg)).toMatchObject({
      createdWorkerStartedAt: Date.parse('2026-10-02T00:00:08Z'),
      botOwnedDispatch: true,
      settled: true
    })
    expect(s1.status === 'ok' && s1.byWorktreeId.get(wtSsh)?.createdWorkerStartedAt).toBeNull()
    db.db.exec(`UPDATE worker_dispatches SET stage='released' WHERE dispatch_id='dfx';`)
    const s2 = snap()
    expect(s2.status === 'ok' && s2.byWorktreeId.get(wtFx)?.settled).toBe(true)

    const wtHeld = createWt('bot/item-held')
    const items = BotItemsStore.open(':memory:')
    closers.push(() => items.dispose())
    const itemHost = mkItemsHost(items)
    const oldTs = '2020-01-01 00:00:00'
    db.db.exec(
      `INSERT INTO runs(id,objective,created_at,updated_at) VALUES('rheld','b','${oldTs}','${oldTs}'); INSERT INTO dispatch_contexts(id,run_id,task_id,status,origin_ref,created_at,completed_at) VALUES('dheld','rheld','th','completed','bot-item:h','${oldTs}','${oldTs}');`
    )
    db.db
      .prepare(
        `INSERT INTO worker_dispatches(dispatch_id,state,stage,worktree_id,effects,created_at,updated_at) VALUES('dheld','succeeded','released',?,?,'${oldTs}','${oldTs}')`
      )
      .run(wtHeld.id, fx(wtHeld.id))
    const item = addItem(items, 'dispatch', 'dheld')
    const tryRetire = () =>
      deleteRetiredRun(db, 'rheld', {
        isLiveHandle: () => false,
        isLivePane: () => false,
        waitedMailboxes: () => [],
        isHeldDispatch: (id) =>
          items
            .activeCleanupHolds({ dispatches: [id], prs: [], automations: [] })
            .dispatches.includes(id)
      })
    expect(tryRetire()).toBe(false)
    const evalHeld = () =>
      runPass({
        wt: wtHeld,
        branch: 'refs/heads/bot/item-held',
        meta: mkMeta({ botOwner: CREATED }),
        db,
        botItems: itemHost
      })
    expect(await evalHeld()).toEqual(keepBot('bot-work-active'))
    items.ownerStatus({ uids: [item.uid], to: 'done' }, { kind: 'owner' })
    expect(tryRetire()).toBe(false)
    for (const mail of items.owedMail(0).mails) {
      items.markMailSent(mail.changes.map((c) => c.event.id))
    }
    expect(tryRetire()).toBe(true)
    expect(await evalHeld()).toEqual(DEL_BOT)
  })
})
