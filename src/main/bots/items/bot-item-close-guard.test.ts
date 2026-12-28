import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { BotItemRegisteredWorktree } from '#shared/bots/items/bot-item-open-work'
import { matchOpenLinkedWorktrees } from '#shared/bots/items/bot-item-open-worktrees'
import { BotItemsStore } from './bot-items-store'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import { botHomeFolder } from '../workspaces/bot-home'
import type { LivePrCheckResult } from './bot-item-close-guard'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BOT_ITEMS_WRITE_METHODS } from '../../runtime/rpc/methods/bots/items/write-methods'
import { parseItemLink } from '../../runtime/rpc/methods/bots/items/write-support'
import type * as WriteSupport from '../../runtime/rpc/methods/bots/items/write-support'
import type * as CloseActsFor from '../../runtime/rpc/methods/bots/items/close-acts-for'

const BOT = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const

vi.mock('../../runtime/rpc/methods/bots/items/write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({
    bot: { id: BOT.botId },
    actor: BOT,
    sessionId: BOT.chatId,
    source: { kind: 'home', title: 'Home Chat' }
  }),
  writeResult: async (_ctx: unknown, outcome: unknown) => outcome
}))

vi.mock('../../runtime/rpc/methods/bots/items/close-acts-for', async (actual) => ({
  ...(await actual<typeof CloseActsFor>()),
  closingChatActsFor: async () => [{ kind: 'owner' }]
}))

const doneMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.done')!
const cancelMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.cancel')!
const setMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.set')!

type TestAutomation = { id: string; name: string; enabled: boolean; on: [] }

function prInfo(
  number: number,
  state: PRInfo['state'],
  title = `PR #${number}`
): { data: PRInfo; fetchedAt: number } {
  return {
    data: {
      number,
      title,
      url: `https://github.com/stablyai/orca/pull/${number}`,
      state,
      checksStatus: 'success',
      updatedAt: '2026-12-01T00:00:00Z',
      mergeable: 'MERGEABLE'
    },
    fetchedAt: 1_000
  }
}

describe('bot item close guard', () => {
  let db: OrchestrationDb
  let store: BotItemsStore

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    store = BotItemsStore.open(':memory:')
  })

  afterEach(() => {
    store.dispose()
    db.close()
  })

  function makeWorker(state: 'running' | 'completed' | 'failed'): string {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Work on PR' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    if (state === 'completed') {
      db.dispatchCompletion.completeDispatch(dispatch.id)
    } else if (state === 'failed') {
      db.dispatchCompletion.failDispatch(dispatch.id, 'Exited', { workerProcessExited: true })
    }
    return dispatch.id
  }

  function createHarness(
    options: {
      prCache?: PersistedState['githubCache']['pr']
      automations?: TestAutomation[]
      refreshPr?: (ref: string) => Promise<LivePrCheckResult | null>
      registeredWorktrees?: BotItemRegisteredWorktree[]
    } = {}
  ) {
    let cache: PersistedState['githubCache'] = { pr: options.prCache ?? {}, issue: {} }
    const automations = options.automations ?? []
    const refreshPr = vi.fn(options.refreshPr ?? (async () => null))
    const listRegisteredWorktrees = vi.fn(async () => options.registeredWorktrees ?? [])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise real BotItemLinkJoin with in-memory DB.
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
    const listAutomations = vi.fn(() => automations)
    const join = new BotItemLinkJoin(workRuntime, () => cache, listAutomations)

    const remote = {
      byNumber: async (n: number) => store.byNumber(n),
      get: async (uid: string) => store.get(uid),
      links: async (uid: string) => store.links(uid),
      close: async (...args: Parameters<BotItemsStore['close']>) => store.close(...args),
      set: async (...args: Parameters<BotItemsStore['set']>) => store.set(...args)
    }

    const botItems = {
      store: () => remote,
      join,
      refreshPrState: (ref: string) => refreshPr(ref),
      listRegisteredWorktrees
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only access these runtime fields.
    const context = {
      runtime: {
        botItems,
        parts: { orchestration: { getOrchestrationDb: () => db } },
        bots: { list: () => [{ id: BOT.botId, name: 'Builder', folder: 'builder' }] }
      }
    } as unknown as Parameters<typeof doneMethod.handler>[1]

    const addItem = (
      title: string,
      links: { kind: 'dispatch' | 'pr' | 'url' | 'file' | 'automation'; ref: string }[] = [],
      status: 'planned' | 'working' = 'working'
    ) => {
      const { uid } = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: 'Home Chat' },
          title,
          status,
          links
        },
        BOT
      )
      return store.get(uid)!
    }

    return { context, refreshPr, addItem }
  }

  it('blocks done and cancel on open/draft PRs, live workers, and active waits with actionable guidance', async () => {
    const liveWorker = makeWorker('running')
    const h = createHarness({
      prCache: { 'repo#open': prInfo(54340, 'draft', 'Open PR') },
      automations: [{ id: 'auto_1', name: 'Watch PR #54340', enabled: true, on: [] }],
      refreshPr: async (ref) => ({
        ref,
        number: 54340,
        url: 'https://github.com/stablyai/orca/pull/54340',
        state: 'draft',
        title: 'Open PR'
      })
    })
    const item = h.addItem('Ship guard', [
      { kind: 'pr', ref: 'stablyai/orca#54340' },
      { kind: 'dispatch', ref: liveWorker },
      { kind: 'automation', ref: 'auto_1' }
    ])

    await expect(
      doneMethod.handler({ item: String(item.number) }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      message: expect.stringMatching(
        /stablyai\/orca#54340 \(draft\)[\s\S]*Live worker: dispatch:[\s\S]*Active wait: automation:auto_1[\s\S]*--force --reason/
      )
    })
    expect(store.getStatus(item.uid)).toBe('working')

    await expect(
      cancelMethod.handler({ item: String(item.number), reason: 'Dropped' }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      message: expect.stringMatching(/--force/)
    })
    expect(store.getStatus(item.uid)).toBe('working')

    await expect(
      setMethod.handler({ item: String(item.number), status: 'done' }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })
    expect(store.getStatus(item.uid)).toBe('working')
  })

  it('aborts close with item_changed if a new link arrives while PR refresh is in flight', async () => {
    let injectConcurrentLink = (): void => {}
    const h = createHarness({
      refreshPr: async (ref) => {
        injectConcurrentLink()
        return {
          ref,
          number: 800,
          url: 'https://github.com/stablyai/orca/pull/800',
          state: 'merged',
          title: 'Merged'
        }
      }
    })
    const item = h.addItem('Race item', [{ kind: 'pr', ref: 'stablyai/orca#800' }])
    injectConcurrentLink = () => {
      store.link(item.uid, [{ kind: 'pr', ref: 'stablyai/orca#801' }], BOT)
    }

    await expect(
      doneMethod.handler({ item: String(item.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_changed' })
    expect(store.getStatus(item.uid)).toBe('working')
  })

  it('keeps cached open PRs blocked when live refresh fails (e.g. private repo 404 or offline)', async () => {
    const h = createHarness({
      prCache: { 'repo#private': prInfo(777, 'open', 'Private PR') },
      refreshPr: async () => null
    })
    const item = h.addItem('Private PR item', [{ kind: 'pr', ref: 'stablyai/orca#777' }])

    await expect(
      doneMethod.handler({ item: String(item.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })
    expect(h.refreshPr).toHaveBeenCalledTimes(1)
    expect(store.getStatus(item.uid)).toBe('working')
  })

  it('aborts guarded close without closing the item when the RPC signal aborts during PR refresh', async () => {
    const ac = new AbortController()
    const h = createHarness({
      refreshPr: async () => {
        ac.abort()
        return null
      }
    })
    const item = h.addItem('Aborted close', [{ kind: 'pr', ref: 'stablyai/orca#5555' }])
    const ctxWithSignal = { ...h.context, signal: ac.signal }
    await expect(doneMethod.handler({ item: String(item.number) }, ctxWithSignal)).rejects.toThrow()
    expect(store.getStatus(item.uid)).toBe('working')
  })

  it('blocks done, set --status done, and cancel when a linked file: child worktree is still open and allows --force --reason override', async () => {
    const wtPath = '/nonexistent/orca/workspaces/orca/feat-child'
    const h = createHarness({
      registeredWorktrees: [
        {
          id: `repo-1::${wtPath}`,
          path: wtPath,
          branch: 'feat/child',
          displayName: 'feat-child',
          isMainWorktree: false,
          hostId: 'local'
        }
      ]
    })
    const item = h.addItem('Child worktree item', [{ kind: 'file', ref: wtPath }])

    await expect(
      doneMethod.handler({ item: String(item.number) }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      data: {
        openWork: {
          worktrees: [
            expect.objectContaining({
              ref: wtPath,
              worktreeId: `repo-1::${wtPath}`,
              displayName: 'feat-child',
              hostId: 'local'
            })
          ]
        }
      }
    })
    expect(store.getStatus(item.uid)).toBe('working')

    await expect(
      setMethod.handler({ item: String(item.number), status: 'done' }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })
    expect(store.getStatus(item.uid)).toBe('working')

    await expect(
      cancelMethod.handler({ item: String(item.number), reason: 'Dropped' }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })
    expect(store.getStatus(item.uid)).toBe('working')

    await doneMethod.handler(
      { item: String(item.number), force: true, reason: 'Keeping worktree for follow-up' },
      h.context
    )
    expect(store.getStatus(item.uid)).toBe('done')

    const cancelable = h.addItem('Force cancel item', [{ kind: 'file', ref: wtPath }])
    await cancelMethod.handler(
      { item: String(cancelable.number), force: true, reason: 'Superseded' },
      h.context
    )
    expect(store.getStatus(cancelable.uid)).toBe('canceled')
  })

  it('excludes main checkouts, folder workspaces, prunable checkouts, non-worktree file paths, and already-removed worktrees', async () => {
    const mainPath = '/Users/dev/repos/orca'
    const folderPath = '/Users/dev/folders/scratch'
    const folderSessionPath = '/Users/dev/folders/proj'
    const childPath = '/Users/dev/workspaces/orca/wt-open'
    const prunablePath = '/Users/dev/workspaces/orca/wt-prunable'
    const removedPath = '/Users/dev/workspaces/orca/wt-removed'
    const h = createHarness({
      registeredWorktrees: [
        { id: `repo-1::${mainPath}`, path: mainPath, branch: 'main', isMainWorktree: true },
        {
          id: 'folder:f1',
          path: folderPath,
          workspaceKind: 'folder-workspace',
          isMainWorktree: false
        },
        {
          id: `repo-folder::${folderSessionPath}::workspace:11111111-1111-4111-8111-111111111111`,
          path: folderSessionPath,
          isMainWorktree: false
        },
        { id: `repo-1::${childPath}`, path: childPath, branch: 'fix/open', isMainWorktree: false },
        {
          id: `repo-1::${prunablePath}`,
          path: prunablePath,
          branch: 'fix/prunable',
          isMainWorktree: false,
          prunable: true
        }
      ]
    })

    const item = h.addItem('Excluded file refs', [
      { kind: 'file', ref: mainPath },
      { kind: 'file', ref: folderPath },
      { kind: 'file', ref: folderSessionPath },
      { kind: 'file', ref: prunablePath },
      { kind: 'file', ref: `${childPath}/README.md` },
      { kind: 'file', ref: '/tmp/notes.md' },
      { kind: 'file', ref: removedPath }
    ])

    await doneMethod.handler({ item: String(item.number) }, h.context)
    expect(store.getStatus(item.uid)).toBe('done')
  })

  it('matches cross-platform file:// URLs, legacy stored refs, literal % paths, darwin /tmp aliases, and isolates cross-host twins', async () => {
    const wt = (
      repo: string,
      path: string,
      branch: string,
      extra: Partial<BotItemRegisteredWorktree> = {}
    ): BotItemRegisteredWorktree => ({
      id: `${repo}::${path}`,
      path,
      branch,
      isMainWorktree: false,
      ...extra
    })
    const relChildPath = join(dirname(botHomeFolder({ folder: 'builder' })), 'wt-rel')
    const h = createHarness({
      registeredWorktrees: [
        wt('repo-win', 'C:\\Users\\Dev\\workspaces\\My Tree', 'fix/win'),
        wt('repo-wsl', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\My Tree', 'fix/wsl'),
        wt('repo-pct', '/Users/dev/workspaces/100%25-ready', 'fix/pct'),
        wt('repo-tmp', '/tmp/wt-legacy', 'fix/tmp'),
        wt('repo-space', '/tmp/wt-space ', 'fix/space'),
        wt('repo-trim', '/tmp/wt-space', 'fix/nospace'),
        wt('repo-tree', '/tmp/My Tree', 'fix/my-tree'),
        wt('repo-rel', relChildPath, 'fix/rel'),
        wt('repo-ssh', '/srv/remote-only/wt-ssh', 'fix/ssh', {
          displayName: 'wt-ssh',
          hostId: 'ssh:box-1'
        }),
        wt('repo-twin', '/srv/shared/wt-twin', 'fix/twin-local', {
          displayName: 'wt-twin-local',
          hostId: 'local'
        }),
        wt('repo-twin', '/srv/shared/wt-twin', 'fix/twin-ssh', {
          displayName: 'wt-twin-ssh',
          hostId: 'ssh:box-1'
        })
      ]
    })
    const expectBlocked = (num: number, expectedWorktrees?: unknown) =>
      expect(doneMethod.handler({ item: String(num) }, h.context)).rejects.toMatchObject(
        expectedWorktrees
          ? { code: 'item_has_open_work', data: { openWork: { worktrees: expectedWorktrees } } }
          : { code: 'item_has_open_work' }
      )

    // M2 + M4 + S2: parseItemLink decodes URI-sourced file:// URLs once without double-decoding %2520; legacy stored /// and //wsl.localhost rows match + remain list-queryable.
    await expectBlocked(
      h.addItem('Win URL', [parseItemLink('file:///c:/Users/Dev/workspaces/My%20Tree/')]).number,
      [expect.objectContaining({ branch: 'fix/win' })]
    )
    await expectBlocked(
      h.addItem('WSL URL', [parseItemLink('file://wsl.localhost/Ubuntu/home/dev/My%20Tree')]).number
    )
    const doubleEncodedWsl = h.addItem('WSL %2520 must not match My Tree', [
      parseItemLink('file://wsl.localhost/Ubuntu/home/dev/My%2520Tree')
    ])
    await doneMethod.handler({ item: String(doubleEncodedWsl.number) }, h.context)
    expect(store.getStatus(doubleEncodedWsl.uid)).toBe('done')
    expect(
      store.worktreeItemStates([
        { id: 'repo-wsl::My Tree', path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\My Tree' }
      ])
    ).toEqual({ 'repo-wsl::My Tree': { hasOpenItem: true, hasDoneItem: false } })

    const legacyPosix = h.addItem('Legacy ///tmp', [{ kind: 'file', ref: '///tmp/wt-legacy' }])
    const legacyPct = h.addItem('Legacy ///tmp/%78', [{ kind: 'file', ref: '///tmp/%78' }])
    const legacyWsl = h.addItem('Legacy //wsl.localhost', [
      { kind: 'file', ref: '//wsl.localhost/Ubuntu/home/dev/My%20Tree' }
    ])
    expect(
      store.link(legacyPosix.uid, [parseItemLink('file:///tmp/wt-legacy')], BOT).unchanged
    ).toBe(true)
    expect(store.links(legacyPosix.uid)).toHaveLength(1)
    await expectBlocked(legacyPosix.number)
    await expectBlocked(legacyWsl.number)
    const listByLink = (raw: string) =>
      store
        .list({ botId: BOT.botId, statuses: ['working'], limit: 50, link: parseItemLink(raw) })
        .items.map((i) => i.uid)
    expect(listByLink('file:///tmp/wt-legacy')).toContain(legacyPosix.uid)
    expect(listByLink('file:///tmp/%78')).toContain(legacyPct.uid)
    expect(listByLink('file://wsl.localhost/Ubuntu/home/dev/My%20Tree')).toContain(legacyWsl.uid)

    await expectBlocked(
      h.addItem('Literal %', [parseItemLink('file:/Users/dev/workspaces/100%25-ready')]).number
    )
    await expectBlocked(
      h.addItem('Encoded URI %', [parseItemLink('file:///Users/dev/workspaces/100%2525-ready')])
        .number
    )
    await expectBlocked(h.addItem('Relative child', [parseItemLink('file:../wt-rel')]).number, [
      expect.objectContaining({ branch: 'fix/rel' })
    ])
    await expectBlocked(
      h.addItem('Trailing space', [parseItemLink('file:/tmp/wt-space ')]).number,
      [expect.objectContaining({ branch: 'fix/space' })]
    )
    const fiveSlashEncoded = h.addItem('Five-slash %2520 must not double-decode', [
      parseItemLink('file://///tmp/My%2520Tree')
    ])
    await doneMethod.handler({ item: String(fiveSlashEncoded.number) }, h.context)
    expect(store.getStatus(fiveSlashEncoded.uid)).toBe('done')

    const localhostToSsh = h.addItem('Localhost to SSH', [
      parseItemLink('file://localhost/srv/remote-only/wt-ssh/')
    ])
    await doneMethod.handler({ item: String(localhostToSsh.number) }, h.context)
    expect(store.getStatus(localhostToSsh.uid)).toBe('done')
    await expectBlocked(
      h.addItem('SSH explicit', [parseItemLink('ssh:box-1:/srv/remote-only/wt-ssh')]).number,
      [expect.objectContaining({ displayName: 'wt-ssh', hostId: 'ssh:box-1' })]
    )
    await expectBlocked(h.addItem('Local twin', [parseItemLink('/srv/shared/wt-twin')]).number, [
      expect.objectContaining({ displayName: 'wt-twin-local', hostId: 'local' })
    ])

    // R2-S1 + S1: macOS folds local /private/tmp <-> /tmp; SSH, POSIX backslashes, and Linux Unicode stay distinct.
    const matchIds = (ref: string, worktrees: BotItemRegisteredWorktree[], plat: NodeJS.Platform) =>
      matchOpenLinkedWorktrees([{ kind: 'file', ref }], worktrees, plat).map((w) => w.worktreeId)
    expect(matchIds('/tmp/wt-mac', [wt('r', '/private/tmp/wt-mac', 'fix/mac')], 'darwin')).toEqual([
      'r::/private/tmp/wt-mac'
    ])
    expect(
      matchIds(
        'ssh:box-1:/tmp/wt-mac',
        [wt('r', '/private/tmp/wt-mac', 'fix/mac', { hostId: 'ssh:box-1' })],
        'darwin'
      )
    ).toEqual([])
    expect(matchIds('/tmp/a\\b', [wt('r', '/tmp/a/b', 'fix/bs')], 'linux')).toEqual([])
    expect(matchIds('/tmp/caf\u00e9', [wt('r', '/tmp/cafe\u0301', 'fix/nfd')], 'linux')).toEqual([])
  })
})
