import { afterEach, describe, expect, it } from 'vitest'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { BotItemLinkJoin } from '../../bots/items/bot-items-link-join'
import type { BotItemsRemote } from '../../bots/items/bot-items-ops'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import type { BotWorkRuntime } from '../../bots/work/bot-work-runtime'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { releaseBotItemCleanupHold } from '../../runtime/rpc/methods/bots/items/release-cleanup-hold'
import type { RpcContext } from '../../runtime/rpc/core'
import {
  botItemHoldsForWorktree,
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence
} from './scan/workspace-cleanup-bot-holds'
import {
  collectWorktreeBotItemsCleanupQuery,
  readBotItemsCleanupHolds
} from './scan/workspace-cleanup-bot-item-holds'
import { readBotOrchestrationSnapshot } from './scan/workspace-cleanup-bot-orchestration'

const NOW = 1_800_000_000_000
const OLD = NOW - 10 * 24 * 60 * 60 * 1000
const INSTALLATION_ID = 'inst-local'
const REPO: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0
}
const WORKTREE_ID = 'repo-1::/tmp/wt-release'
const WORKTREE_PATH = '/tmp/wt-release'
const BRANCH = 'refs/heads/bot/release'
const PR_REF = 'org/repo-1#42'
const PR_URL = 'https://github.com/org/repo-1/pull/42'
const BOT = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
const OTHER_BOT = { kind: 'bot', botId: 'bot-2', chatId: 'chat-2' } as const
const OWNER = { kind: 'owner' } as const

function makePR(state: PRInfo['state']): PRInfo {
  return {
    number: 42,
    title: 'Release PR',
    state,
    url: PR_URL,
    checksStatus: 'success',
    updatedAt: '2026-12-01T00:00:00Z',
    mergeable: 'MERGEABLE'
  }
}

function makeSummary(worktreeId = WORKTREE_ID, path = WORKTREE_PATH): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies summary fields read by cleanup.
  return {
    workspaceKind: 'git',
    worktreeId,
    repoId: REPO.id,
    path,
    displayName: 'wt-release',
    branch: BRANCH,
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    createdAt: OLD - 60_000,
    lastActivityAt: OLD,
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
}

function makeMeta(): WorktreeMeta {
  return mergeWorktreeMetaForWrite(undefined, {
    lastActivityAt: OLD,
    linkedPR: 42,
    botOwner: { botId: BOT.botId, how: 'created', installationId: INSTALLATION_ID }
  })
}

const CLEAN_INPUT = {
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

const openDbs: { close?: () => void; dispose?: () => void }[] = []

afterEach(() => {
  while (openDbs.length > 0) {
    const entry = openDbs.pop()!
    entry.dispose?.()
    entry.close?.()
  }
})

function createFixture(
  options: { prState?: PRInfo['state']; refreshPr?: (ref: string) => Promise<null> } = {}
) {
  const db = new OrchestrationDb(':memory:')
  const items = BotItemsStore.open(':memory:')
  openDbs.push({ close: () => db.close(), dispose: () => items.dispose() })
  db.db.prepare("INSERT OR IGNORE INTO runs (id, objective) VALUES ('run-1', 'bot')").run()
  let dispatchSeq = 0
  const settledDispatchIds: string[] = []
  const addWorker = (settled: boolean, worktreeId = WORKTREE_ID): string => {
    const task = db.tasks.createTask({ runId: 'run-1', spec: `work ${++dispatchSeq}` })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    if (settled) {
      db.dispatchCompletion.completeDispatch(dispatch.id)
      settledDispatchIds.push(dispatch.id)
    }
    const effects = JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }])
    if (settled) {
      db.db
        .prepare(
          `UPDATE worker_dispatches
              SET state = 'succeeded', stage = 'released', worktree_id = ?, effects = ?
            WHERE dispatch_id = ?`
        )
        .run(worktreeId, effects, dispatch.id)
    } else {
      db.db
        .prepare(`UPDATE worker_dispatches SET worktree_id = ?, effects = ? WHERE dispatch_id = ?`)
        .run(worktreeId, effects, dispatch.id)
    }
    return dispatch.id
  }
  const prCache = {
    'repo-1::bot/release': {
      data: makePR(options.prState ?? 'merged'),
      fetchedAt: NOW
    }
  }
  const meta = makeMeta()
  const store = partialRuntimeStore({
    getRepos: () => [REPO],
    getWorktreeMeta: (id) => (id === WORKTREE_ID ? meta : undefined),
    getGitHubCache: () => ({ pr: prCache, issue: {} }),
    getBots: () => []
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise the real join with an in-memory orchestration DB.
  const workRuntime = {
    parts: {
      orchestration: {
        getOrchestrationDb: () => db,
        getOrchestrationFleetAgentStatusSnapshot: () => []
      },
      host: { getAgentStatusSnapshotFn: null },
      agents: { checkTerminalAgentPresence: async () => null }
    }
  } as unknown as BotWorkRuntime
  const join = new BotItemLinkJoin(
    workRuntime,
    () => ({ pr: prCache, issue: {} }),
    () => []
  )
  const refreshPr = options.refreshPr ?? (async () => null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise the real join and store.
  const remote = {
    links: async (uid: string) => items.links(uid),
    get: async (uid: string) => items.get(uid),
    releaseCleanupHold: async (...args: Parameters<BotItemsStore['releaseCleanupHold']>) =>
      items.releaseCleanupHold(...args)
  } as unknown as BotItemsRemote
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: release action reads only these runtime parts.
  const context = {
    runtime: {
      parts: {
        bots: {
          botItems: {
            store: () => remote,
            join,
            refreshPrState: refreshPr
          }
        }
      }
    }
  } as unknown as RpcContext
  const snapshot = () =>
    readBotOrchestrationSnapshot({
      getOrchestrationDb: () => db,
      worktreeIds: [WORKTREE_ID],
      bots: [],
      records: null
    })
  const cleanup = async (paths = [WORKTREE_PATH]) => {
    const orchestrationSnapshot = snapshot()
    const summary = makeSummary(WORKTREE_ID, WORKTREE_PATH)
    const query = collectWorktreeBotItemsCleanupQuery({
      store,
      prCache,
      worktrees: [summary],
      repos: new Map([[REPO.id, REPO]]),
      orchestrationSnapshot
    })
    const holds = await readBotItemsCleanupHolds({
      ...query,
      existingStore: async () => ({
        activeCleanupHolds: async (q) => items.activeCleanupHolds(q)
      }),
      ...(paths.length > 1
        ? {
            worktreePaths: paths,
            checkouts: paths.map((path) => ({
              path,
              dispatches: query.dispatches,
              prs: query.prs,
              automations: query.automations
            }))
          }
        : {})
    })
    const evaluation = evaluateBotWorkspaceEvidence({
      summary,
      repo: REPO,
      store,
      input: CLEAN_INPUT,
      prCache,
      botHomeKeys: new Set(),
      automationIndex: buildBotAutomationIndex(store),
      orchestrationSnapshot,
      botItemsHolds: holds,
      heldFileWorktreeIds: new Set(),
      isSharedFolderMember: false,
      ownInstallationId: INSTALLATION_ID,
      now: NOW
    })
    return { holds, evaluation, orchestrationSnapshot }
  }
  const addItem = (links: { kind: 'dispatch' | 'pr'; ref: string }[], actor = BOT) => {
    const { uid } = items.add(
      {
        ownerBotId: actor.botId,
        chatId: actor.chatId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Telemetry wait',
        status: 'working',
        links
      },
      actor
    )
    items.set(uid, { status: 'waiting', note: 'waiting on telemetry' }, actor)
    return items.get(uid)!
  }
  return {
    db,
    items,
    store,
    context,
    addWorker,
    settledDispatchIds,
    addItem,
    cleanup,
    snapshot,
    prCache
  }
}

describe('explicit bot-item worktree cleanup hold release', () => {
  it('releases a settled dispatch and merged PR hold per checkout, preserving status, wait, links, and audit history', async () => {
    const f = createFixture()
    const dispatchId = f.addWorker(true)
    expect(dispatchId).toBeTruthy()
    const item = f.addItem([
      { kind: 'dispatch', ref: dispatchId },
      { kind: 'pr', ref: PR_REF }
    ])
    const waitEvent = item.waitEvent
    const originalLinks = f.items.links(item.uid)
    const before = await f.cleanup()
    expect(before.holds.status).toBe('ok')
    expect(before.evaluation.blockers).toContain('bot-work-active')
    expect(before.evaluation.qualifiesForBotWorkspace).toBe(true)

    await expect(
      releaseBotItemCleanupHold({
        context: f.context,
        item,
        checkout: WORKTREE_PATH,
        actor: OTHER_BOT
      })
    ).rejects.toMatchObject({ code: 'not_owner' })
    expect((await f.cleanup()).evaluation.blockers).toContain('bot-work-active')

    const outcome = await releaseBotItemCleanupHold({
      context: f.context,
      item,
      checkout: WORKTREE_PATH,
      actor: OWNER,
      reason: 'remaining wait is telemetry-only'
    })
    expect(outcome.released).toEqual([`dispatch:${dispatchId}`, `pr:${PR_REF}`])
    const after = await f.cleanup()
    expect(after.holds.status).toBe('ok')
    expect(after.evaluation.blockers).not.toContain('bot-work-active')
    expect(after.evaluation.qualifiesForBotWorkspace).toBe(true)

    const current = f.items.get(item.uid)!
    expect(current.status).toBe('waiting')
    expect(current.waitEvent).toBe(waitEvent)
    expect(f.items.links(item.uid)).toEqual(originalLinks)
    const events = f.items.events(item.uid, 0, 20)
    expect(events.some((event) => event.kind === 'cleanup_hold_released')).toBe(true)
    expect(events.find((event) => event.kind === 'cleanup_hold_released')?.actor).toEqual(OWNER)
    expect(events.find((event) => event.kind === 'cleanup_hold_released')?.data).toMatchObject({
      checkout: WORKTREE_PATH,
      links: [`dispatch:${dispatchId}`, `pr:${PR_REF}`],
      note: 'remaining wait is telemetry-only'
    })
    const statusEvents = events.filter((event) => event.kind === 'status')
    expect(statusEvents.at(-1)?.data).toMatchObject({ to: 'waiting', note: 'waiting on telemetry' })
  })

  it('keeps independent checkouts and other items held until each has its own release', async () => {
    const f = createFixture()
    const dispatchId = f.addWorker(true)
    const item = f.addItem([
      { kind: 'dispatch', ref: dispatchId },
      { kind: 'pr', ref: PR_REF }
    ])
    const otherItem = f.addItem([{ kind: 'dispatch', ref: dispatchId }])
    const secondPath = '/tmp/wt-release-other'
    const before = await f.cleanup([WORKTREE_PATH, secondPath])
    expect(before.holds.status).toBe('ok')
    if (before.holds.status !== 'ok') {
      return
    }
    const beforeA = botItemHoldsForWorktree(before.holds, WORKTREE_PATH)
    const beforeB = botItemHoldsForWorktree(before.holds, secondPath)
    expect(beforeA.dispatches.has(dispatchId)).toBe(true)
    expect(beforeB.dispatches.has(dispatchId)).toBe(true)

    await releaseBotItemCleanupHold({
      context: f.context,
      item,
      checkout: WORKTREE_PATH,
      actor: BOT
    })
    const afterFirst = await f.cleanup([WORKTREE_PATH, secondPath])
    expect(afterFirst.holds.status).toBe('ok')
    if (afterFirst.holds.status !== 'ok') {
      return
    }
    expect(
      botItemHoldsForWorktree(afterFirst.holds, WORKTREE_PATH).dispatches.has(dispatchId)
    ).toBe(true)
    expect(botItemHoldsForWorktree(afterFirst.holds, secondPath).dispatches.has(dispatchId)).toBe(
      true
    )
    expect((await f.cleanup()).evaluation.blockers).toContain('bot-work-active')

    await releaseBotItemCleanupHold({
      context: f.context,
      item: otherItem,
      checkout: WORKTREE_PATH,
      actor: BOT
    })
    const afterBoth = await f.cleanup([WORKTREE_PATH, secondPath])
    expect(afterBoth.holds.status).toBe('ok')
    if (afterBoth.holds.status !== 'ok') {
      return
    }
    expect(botItemHoldsForWorktree(afterBoth.holds, WORKTREE_PATH).dispatches.has(dispatchId)).toBe(
      false
    )
    expect(botItemHoldsForWorktree(afterBoth.holds, secondPath).dispatches.has(dispatchId)).toBe(
      true
    )
    expect((await f.cleanup()).evaluation.blockers).not.toContain('bot-work-active')
  })

  it('retains holds for active or retained work, open PRs, new links, and reopened items', async () => {
    const f = createFixture()
    const dispatchId = f.addWorker(true)
    const item = f.addItem([
      { kind: 'dispatch', ref: dispatchId },
      { kind: 'pr', ref: PR_REF }
    ])
    await releaseBotItemCleanupHold({
      context: f.context,
      item,
      checkout: WORKTREE_PATH,
      actor: BOT
    })
    expect((await f.cleanup()).evaluation.blockers).not.toContain('bot-work-active')

    // New work linked after release is not covered by the persisted release snapshot.
    const secondDispatch = f.addWorker(true)
    f.items.link(item.uid, [{ kind: 'dispatch', ref: secondDispatch }], BOT)
    const afterNewLink = await f.cleanup()
    expect(afterNewLink.evaluation.blockers).toContain('bot-work-active')

    // A reopened item is restarted work: the release trigger drops old releases so its links hold again.
    f.items.ownerStatus({ uids: [item.uid], to: 'done' }, OWNER, NOW)
    for (const mail of f.items.owedMail(0).mails) {
      f.items.markMailSent(mail.changes.map((change) => change.event.id))
    }
    f.items.ownerStatus({ uids: [item.uid], to: 'working' }, OWNER, NOW + 1)
    const afterReopen = await f.cleanup()
    expect(afterReopen.evaluation.blockers).toContain('bot-work-active')

    // A live linked worker cannot be released.
    const activeDispatch = f.addWorker(false)
    const activeItem = f.addItem([{ kind: 'dispatch', ref: activeDispatch }])
    await expect(
      releaseBotItemCleanupHold({
        context: f.context,
        item: activeItem,
        checkout: WORKTREE_PATH,
        actor: BOT
      })
    ).rejects.toMatchObject({ code: 'item_has_open_work' })

    // An open or unknown PR cannot be released.
    const openFixture = createFixture({ prState: 'open' })
    const openDispatch = openFixture.addWorker(true)
    const openItem = openFixture.addItem([
      { kind: 'dispatch', ref: openDispatch },
      { kind: 'pr', ref: PR_REF }
    ])
    await expect(
      releaseBotItemCleanupHold({
        context: openFixture.context,
        item: openItem,
        checkout: WORKTREE_PATH,
        actor: BOT
      })
    ).rejects.toMatchObject({ code: 'item_has_open_work' })

    // A retained terminal keeps the checkout held independently of the released item.
    const retainedFixture = createFixture()
    const retainedDispatch = retainedFixture.addWorker(true)
    const retainedItem = retainedFixture.addItem([
      { kind: 'dispatch', ref: retainedDispatch },
      { kind: 'pr', ref: PR_REF }
    ])
    retainedFixture.db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
          (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, ownership_state, release_state)
         VALUES ('res-retained', ?, ?, ?, 'worker:retained', 'owned', 'retained')`
      )
      .run(retainedDispatch, retainedDispatch, WORKTREE_ID)
    await releaseBotItemCleanupHold({
      context: retainedFixture.context,
      item: retainedItem,
      checkout: WORKTREE_PATH,
      actor: OWNER
    })
    expect((await retainedFixture.cleanup()).evaluation.blockers).toContain('bot-work-active')
  })
})
