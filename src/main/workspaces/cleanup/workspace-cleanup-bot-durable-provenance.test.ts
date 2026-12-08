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
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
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
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const CREATED_OWNER: WorkspaceBotOwner = {
  installationId: 'inst-local',
  botId: 'bot-deleted',
  how: 'created'
}
const HANDED_OWNER: WorkspaceBotOwner = {
  installationId: 'inst-local',
  botId: 'bot-1',
  how: 'handed-over'
}
const tempDirs: string[] = []
const openResources: { close: () => void }[] = []

function testGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES'
  ]) {
    delete env[key]
  }
  return env
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: testGitEnv() }).trim()
}

function createRealWorktree(opts?: { branch?: string; commitFeature?: boolean }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bot-prov-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt')
  const branch = opts?.branch ?? 'bot/durable'
  execFileSync('git', ['init', '-b', 'main', repoPath], { encoding: 'utf8', env: testGitEnv() })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, ['add', '.'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['worktree', 'add', '-b', branch, worktreePath, 'main'])
  if (opts?.commitFeature) {
    writeFileSync(join(worktreePath, 'feature.txt'), 'bot work\n')
    git(worktreePath, ['add', 'feature.txt'])
    git(worktreePath, ['commit', '-m', 'bot work'])
  }
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  return {
    repo,
    worktreePath,
    worktreeId: `${repo.id}::${worktreePath}`,
    headOid: git(worktreePath, ['rev-parse', 'HEAD'])
  }
}

function makeSummary(
  worktreeId: string,
  repoId: string,
  path: string,
  branch: string,
  overrides: Partial<RuntimeWorktreePsSummary> = {}
): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture provides the cleanup summary fields exercised here.
  return {
    workspaceKind: 'git',
    worktreeId,
    repoId,
    path,
    displayName: 'bot-wt',
    branch,
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    createdAt: OLD_ACTIVITY - 60_000,
    lastActivityAt: OLD_ACTIVITY,
    unverifiableTerminalCount: 0,
    agents: [],
    ...overrides
  } as unknown as RuntimeWorktreePsSummary
}

function makeMeta(overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    displayName: 'wt',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: OLD_ACTIVITY,
    ...overrides
  }
}

function makePR(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 42,
    title: 'Bot PR',
    state: 'merged',
    url: 'https://github.com/org/repo-1/pull/42',
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN',
    ...overrides
  }
}

async function evaluateWorktreeCleanupPass(args: {
  wt: ReturnType<typeof createRealWorktree>
  branch: string
  meta?: WorktreeMeta
  db?: OrchestrationDb | null
  now?: number
  lastActivityAt?: number
  prCache?: Record<string, { data: PRInfo; fetchedAt: number }>
  summaryOverrides?: Partial<RuntimeWorktreePsSummary>
  botItems?: BotItemsHost
  onBackfill?: (ids: readonly string[]) => void
}) {
  const now = args.now ?? NOW
  const store = partialRuntimeStore({
    getRepos: () => [args.wt.repo],
    getBots: () => [],
    getWorktreeMeta: (id) => (id === args.wt.worktreeId ? args.meta : undefined),
    getGitHubCache: () => ({ pr: args.prCache ?? {}, issue: {} })
  })
  const [workspace] = await collectWorkspaceCleanupWorkspaces({
    store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies cleanup host methods.
    runtime: {
      getWorktreePs: async () => ({
        truncated: false,
        worktrees: [
          makeSummary(
            args.wt.worktreeId,
            args.wt.repo.id,
            args.wt.worktreePath,
            args.branch,
            args.summaryOverrides
          )
        ]
      }),
      getExistingOrchestrationDb: () => args.db ?? null,
      ...(args.botItems ? { botItems: args.botItems } : {}),
      ...(args.onBackfill
        ? {
            hostPRCache: {
              record: () => {},
              backfill: async (o?: { worktreeIds?: readonly string[] }) => {
                args.onBackfill?.(o?.worktreeIds ?? [])
              }
            }
          }
        : {})
    } as unknown as OrcaRuntimeService,
    globalRules: getDefaultWorkspaceCleanupRules(),
    now,
    readPairedFolderChildren: async () => ({ complete: true, children: [] })
  })
  return evaluateWorkspaceCleanup(
    { ...workspace!.input, lastActivityAt: args.lastActivityAt ?? OLD_ACTIVITY },
    workspace!.policy,
    now
  )
}

function makeHostScopedState(
  repo: Repo,
  worktreeId: string,
  localMeta: WorktreeMeta,
  remoteMeta: WorktreeMeta
) {
  const state = getDefaultPersistedState(repo.path)
  const localKey = canonicalWorktreeIdentity({
    worktreeId,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    instanceId: 'local-inst'
  })
  state.worktreeMeta[worktreeId] = {
    ...remoteMeta,
    hostId: 'ssh:remote-host',
    instanceId: 'remote-inst'
  }
  state.worktreeMetaByIdentity = {
    [localKey]: { ...localMeta, hostId: LOCAL_EXECUTION_HOST_ID, instanceId: 'local-inst' }
  }
  state.worktreeIdentityAliases = {
    [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, worktreeId)]: [localKey]
  }
  return { state }
}

afterEach(() => {
  while (openResources.length > 0) {
    openResources.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('bot durable provenance, paired-server cleanup, host-scoped meta, and terminal-less workers', () => {
  it('qualifies pruned >24h and deleted-bot worktrees via botOwner created while never deleting handed-over or client-automation checkouts', async () => {
    const wt = createRealWorktree({ branch: 'bot/pruned', commitFeature: true })
    const db = new OrchestrationDb(':memory:')
    openResources.push({ close: () => db.close() })
    const mergedCache = {
      'repo-1::bot/pruned': {
        data: makePR({ state: 'merged', headSha: wt.headOid }),
        fetchedAt: NOW
      }
    }
    const check = (meta: WorktreeMeta, now: number, prCache?: typeof mergedCache) =>
      evaluateWorktreeCleanupPass({ wt, branch: 'refs/heads/bot/pruned', meta, db, now, prCache })

    // Empty orchestration DB simulates post-24h retirement; empty bot list simulates a deleted bot.
    expect(await check(makeMeta({ botOwner: CREATED_OWNER }), OLD_ACTIVITY + 6 * DAY_MS)).toEqual({
      action: 'keep',
      cause: 'no-rule-matched'
    })
    expect(await check(makeMeta({ botOwner: CREATED_OWNER }), OLD_ACTIVITY + 8 * DAY_MS)).toEqual({
      action: 'delete',
      reason: 'bot-workspace'
    })
    expect(await check(makeMeta({ botOwner: CREATED_OWNER }), NOW, mergedCache)).toEqual({
      action: 'delete',
      reason: 'bot-workspace'
    })
    // Handed-over worktrees MUST never qualify even when merged/8d idle and without a lineage edge.
    expect(
      await check(makeMeta({ botOwner: HANDED_OWNER }), OLD_ACTIVITY + 8 * DAY_MS, mergedCache)
    ).toEqual({
      action: 'keep',
      cause: 'no-rule-matched'
    })
    // Client-origin automation on a botOwner-stamped worktree must fail closed.
    expect(
      await check(
        makeMeta({
          botOwner: CREATED_OWNER,
          automationProvenance: {
            kind: 'created-by-automation',
            origin: 'client',
            automationId: 'auto-1',
            automationRunId: 'run-1',
            automationNameSnapshot: 'Auto',
            automationRunTitleSnapshot: 'Run',
            executionTargetType: 'local',
            executionTargetId: LOCAL_EXECUTION_HOST_ID,
            projectId: wt.repo.id,
            createdAt: OLD_ACTIVITY
          }
        }),
        OLD_ACTIVITY + 8 * DAY_MS
      )
    ).toEqual({ action: 'keep', cause: 'bot-storage-unverified', reason: 'bot-workspace' })
  })

  it('admits direct bot worktree creates into bot-only PR backfill and enforces open-pr, bot-items, dirty, pinned, and 1h grace holds', async () => {
    const wt = createRealWorktree({ branch: 'bot/direct-create' })
    const items = BotItemsStore.open(':memory:')
    openResources.push({ close: () => items.dispose() })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture only exercises BotItemsHost reads.
    const itemHost = new BotItemsHost({
      db: {
        items: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup only calls activeCleanupHolds.
          ({ activeCleanupHolds: async (q) => items.activeCleanupHolds(q) }) as BotItemsRemote
      },
      workRuntime: {}
    } as unknown as BotItemsHostDeps)
    itemHost.store(false)
    const backfilledIds: string[] = []
    const run = (overrides: Partial<Parameters<typeof evaluateWorktreeCleanupPass>[0]> = {}) =>
      evaluateWorktreeCleanupPass({
        wt,
        branch: 'refs/heads/bot/direct-create',
        meta: makeMeta({ botOwner: CREATED_OWNER }),
        onBackfill: (ids) => backfilledIds.push(...ids),
        ...overrides
      })

    expect(await run()).toEqual({ action: 'delete', reason: 'bot-workspace' })
    expect(backfilledIds).toContain(wt.worktreeId)
    expect(await run({ lastActivityAt: NOW - 5 * 60_000 })).toEqual({
      action: 'keep',
      cause: 'recently-active',
      reason: 'bot-workspace'
    })
    expect(await run({ summaryOverrides: { isPinned: true } })).toEqual({
      action: 'keep',
      cause: 'pinned'
    })
    expect(
      await run({
        prCache: {
          'repo-1::bot/direct-create': { data: makePR({ state: 'open' }), fetchedAt: NOW }
        }
      })
    ).toEqual({ action: 'keep', cause: 'open-pr', reason: 'bot-workspace' })

    items.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home' },
        title: 'Track PR',
        status: 'working',
        links: [{ kind: 'pr', ref: 'org/repo-1#42' }]
      },
      { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
    )
    expect(
      await run({
        botItems: itemHost,
        prCache: {
          'repo-1::bot/direct-create': { data: makePR({ state: 'merged' }), fetchedAt: NOW }
        }
      })
    ).toEqual({ action: 'keep', cause: 'bot-work-active', reason: 'bot-workspace' })

    writeFileSync(join(wt.worktreePath, 'untracked.txt'), 'wip\n')
    expect(await run()).toEqual({ action: 'keep', cause: 'no-rule-matched' })
  })

  it('blocks paired-server remote bot workers until settled/released/acked, then cleans them while keeping non-bot remote dispatches fail-closed', async () => {
    const wt = createRealWorktree({ branch: 'bot/remote-worker' })
    const db = new OrchestrationDb(':memory:')
    openResources.push({ close: () => db.close() })
    const remoteOwner: WorkspaceBotOwner = {
      installationId: 'remote-home-inst',
      botId: 'remote-bot-1',
      how: 'created'
    }
    const evalOnOrcad = (botOwner?: WorkspaceBotOwner) =>
      evaluateWorktreeCleanupPass({
        wt,
        branch: 'refs/heads/bot/remote-worker',
        meta: makeMeta({ botOwner }),
        db
      })

    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments
          (dispatch_id, task_id, home_peer_fingerprint, runtime_epoch, state, stage, worktree_id, terminal_handle)
         VALUES ('rdisp-1', 'rtask-1', 'fp-1', 'ep-1', 'ready', 'ready', ?, 'term-r1')`
      )
      .run(wt.worktreeId)
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
          (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, ownership_state, release_state)
         VALUES ('rres-1', 'rdisp-1', 'rdisp-1', ?, 'term-r1', 'owned', 'retained')`
      )
      .run(wt.worktreeId)
    expect(await evalOnOrcad(remoteOwner)).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    db.db
      .prepare(
        `UPDATE remote_dispatch_attachments SET state = 'succeeded' WHERE dispatch_id = 'rdisp-1'`
      )
      .run()
    expect(await evalOnOrcad(remoteOwner)).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    db.db
      .prepare(
        `UPDATE worker_terminal_resources SET ownership_state = 'released', release_state = 'released' WHERE id = 'rres-1'`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO remote_questions (message_id, dispatch_id, status) VALUES ('rq-1', 'rdisp-1', 'pending')`
      )
      .run()
    expect(await evalOnOrcad(remoteOwner)).toEqual({
      action: 'keep',
      cause: 'bot-work-active',
      reason: 'bot-workspace'
    })

    db.db.prepare(`UPDATE remote_questions SET status = 'answered' WHERE message_id = 'rq-1'`).run()
    db.db
      .prepare(
        `INSERT INTO federation_relay_items (dispatch_id, direction, sequence, message_id, kind, payload, byte_count)
         VALUES ('rdisp-1', 'to_home', 1, 'rel-1', 'worker_done', '{}', 2)`
      )
      .run()
    expect(await evalOnOrcad(remoteOwner)).toEqual({
      action: 'keep',
      cause: 'bot-work-active',
      reason: 'bot-workspace'
    })

    db.db
      .prepare(
        `UPDATE federation_relay_items SET acked_at = datetime('now') WHERE message_id = 'rel-1'`
      )
      .run()
    expect(await evalOnOrcad(remoteOwner)).toEqual({ action: 'delete', reason: 'bot-workspace' })
    // Non-bot remote dispatch (no botOwner) stays fail-closed.
    expect(await evalOnOrcad(undefined)).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    // Post-24h retirement (rows removed) still qualifies via durable botOwner.
    db.db.exec(
      `DELETE FROM federation_relay_items; DELETE FROM remote_questions; DELETE FROM worker_terminal_resources; DELETE FROM remote_dispatch_attachments;`
    )
    expect(await evalOnOrcad(remoteOwner)).toEqual({ action: 'delete', reason: 'bot-workspace' })
  })

  it('reads host-scoped metadata for same-ID local/remote twins without leaking botOwner or linkedPR across hosts', () => {
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const worktreeId = 'repo-1::/tmp/shared-id-wt'
    const summary = makeSummary(worktreeId, repo.id, '/tmp/shared-id-wt', 'refs/heads/feat/twin')
    const baseInput: WorkspaceCleanupEvaluationInput = {
      reasons: [],
      blockers: [],
      lastActivityAt: OLD_ACTIVITY,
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
      const state = makeHostScopedState(repo, worktreeId, localMeta, remoteMeta)
      const store = partialRuntimeStore({
        getRepos: () => [repo],
        getWorktreeMeta: (id) => state.state.worktreeMeta[id],
        peekWorktreeMetaForHost: (id, hostId) => peekWorktreeMetaForHost(state, id, hostId)
      })
      const automationIndex = buildBotAutomationIndex(store)
      return {
        potential: isPotentialBotSummary({
          summary,
          store,
          botHomeKeys: new Set(),
          automationIndex,
          orchestrationByWorktreeId: null,
          orchestrationUnverified: false
        }),
        evaluated: evaluateBotWorkspaceEvidence({
          summary,
          repo,
          store,
          input: baseInput,
          prCache,
          botHomeKeys: new Set(),
          automationIndex,
          orchestrationSnapshot: { status: 'absent' },
          botItemsHolds: { status: 'absent' },
          heldFileWorktreeIds: new Set(),
          isSharedFolderMember: false,
          now: NOW
        })
      }
    }

    // Remote twin has botOwner='created', local twin is human -> MUST NOT qualify.
    const humanLocal = evalTwin(makeMeta(), makeMeta({ botOwner: CREATED_OWNER }))
    expect(humanLocal.potential).toBe(false)
    expect(humanLocal.evaluated.qualifiesForBotWorkspace).toBe(false)

    // Local twin has botOwner='created' + linkedPR 99, remote twin has neither -> uses local host meta.
    const openPr = evalTwin(makeMeta({ botOwner: CREATED_OWNER, linkedPR: 99 }), makeMeta(), {
      'repo-1::feat/twin': { data: makePR({ number: 99, state: 'open' }), fetchedAt: NOW }
    })
    expect(openPr.potential).toBe(true)
    expect(openPr.evaluated.blockers).toContain('open-pr')

    const mergedPr = evalTwin(makeMeta({ botOwner: CREATED_OWNER, linkedPR: 99 }), makeMeta(), {
      'repo-1::feat/twin': { data: makePR({ number: 99, state: 'merged' }), fetchedAt: NOW }
    })
    expect(mergedPr.evaluated.blockers).not.toContain('open-pr')
    expect(mergedPr.evaluated.qualifiesForBotWorkspace).toBe(true)
  })

  it('falls back to effect and dispatch timestamps for startup-failed terminal-less workers once released', () => {
    const db = new OrchestrationDb(':memory:')
    openResources.push({ close: () => db.close() })
    const [wtEffect, wtLegacy, wtSsh] = [
      'repo-1::/tmp/wt-effect-ts',
      'repo-1::/tmp/wt-legacy-ts',
      'repo-1::/tmp/wt-ssh-ts'
    ]
    const effectCreatedAt = Date.parse('2026-10-01T00:00:00Z')
    db.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-fail', 'bot')`).run()
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, status, origin_ref, created_at, completed_at, host_scope)
         VALUES
          ('d-effect', 'run-fail', 't-1', 'failed', 'bot-item:1', '2026-10-01 00:00:00', '2026-10-01 00:00:05', NULL),
          ('d-legacy', 'run-fail', 't-2', 'failed', 'bot-item:2', '2026-10-02 00:00:00', '2026-10-02 00:00:08', NULL),
          ('d-ssh', 'run-fail', 't-3', 'failed', 'bot-item:3', '2026-10-03 00:00:00', '2026-10-03 00:00:05', '{"kind":"ssh","targetId":"box"}')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, effects, created_at)
         VALUES
          ('d-effect', 'failed', 'worktree_created', ?, ?, '2026-10-01 00:00:00'),
          ('d-legacy', 'failed', 'released', ?, ?, '2026-10-02 00:00:00'),
          ('d-ssh', 'failed', 'released', ?, ?, '2026-10-03 00:00:00')`
      )
      .run(
        wtEffect,
        JSON.stringify([
          { kind: 'worktree', action: 'created_child', id: wtEffect, createdAt: effectCreatedAt }
        ]),
        wtLegacy,
        JSON.stringify([{ kind: 'worktree', action: 'created_child', id: wtLegacy }]),
        wtSsh,
        JSON.stringify([{ kind: 'worktree', action: 'created_child', id: wtSsh }])
      )

    const read = () =>
      readBotOrchestrationSnapshot({
        getOrchestrationDb: () => db,
        worktreeIds: [wtEffect, wtLegacy, wtSsh],
        bots: [],
        records: null
      })

    const beforeRelease = read()
    expect(beforeRelease.status).toBe('ok')
    if (beforeRelease.status !== 'ok') {
      return
    }
    expect(beforeRelease.byWorktreeId.get(wtEffect)).toMatchObject({
      createdWorkerStartedAt: effectCreatedAt,
      botOwnedDispatch: true,
      hasActiveOrRetainedWorker: true,
      settled: false
    })
    expect(beforeRelease.byWorktreeId.get(wtLegacy)).toMatchObject({
      createdWorkerStartedAt: Date.parse('2026-10-02T00:00:08Z'),
      botOwnedDispatch: true,
      hasActiveOrRetainedWorker: false,
      settled: true
    })
    expect(beforeRelease.byWorktreeId.get(wtSsh)?.createdWorkerStartedAt).toBeNull()

    db.db
      .prepare(`UPDATE worker_dispatches SET stage = 'released' WHERE dispatch_id = 'd-effect'`)
      .run()
    const afterRelease = read()
    expect(afterRelease.status).toBe('ok')
    if (afterRelease.status !== 'ok') {
      return
    }
    expect(afterRelease.byWorktreeId.get(wtEffect)).toMatchObject({
      createdWorkerStartedAt: effectCreatedAt,
      botOwnedDispatch: true,
      hasActiveOrRetainedWorker: false,
      settled: true
    })
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const store = partialRuntimeStore({ getRepos: () => [repo] })
    expect(
      evaluateBotWorkspaceEvidence({
        summary: makeSummary(wtEffect, repo.id, '/tmp/wt-effect-ts', 'refs/heads/bot/failed', {
          createdAt: effectCreatedAt
        }),
        repo,
        store,
        input: {
          reasons: [],
          blockers: [],
          lastActivityAt: OLD_ACTIVITY,
          git: {
            checkedAt: NOW,
            clean: true,
            upstreamAhead: 0,
            upstreamBehind: 0,
            merge: { aheadOfDefault: 0, headInDefaultBranch: true }
          }
        },
        prCache: {},
        botHomeKeys: new Set(),
        automationIndex: buildBotAutomationIndex(store),
        orchestrationSnapshot: afterRelease,
        botItemsHolds: { status: 'absent' },
        heldFileWorktreeIds: new Set(),
        isSharedFolderMember: false,
        now: NOW
      }).qualifiesForBotWorkspace
    ).toBe(true)
  })
})
