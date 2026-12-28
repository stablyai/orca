import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { BotItemRegisteredWorktree } from '#shared/bots/items/bot-item-open-work'
import { BotItemsStore } from './bot-items-store'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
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
      getOrchestrationDb: () => db,
      getOrchestrationFleetAgentStatusSnapshot: () => [],
      parts: { agents: { checkTerminalAgentPresence: async () => null } }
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
      views: (items: { uid: string }[]) =>
        Promise.all(
          items.map(async (item) => {
            const rawLinks = store.links(item.uid)
            const dispatchRefs = rawLinks.flatMap((l) => (l.kind === 'dispatch' ? [l.ref] : []))
            const workers = await join.readLinkedWorkers(dispatchRefs)
            return {
              uid: item.uid,
              links: rawLinks.map((l) => join.linkView(l, workers.get(l.ref)))
            }
          })
        ),
      refreshPrState: (ref: string) => refreshPr(ref),
      listRegisteredWorktrees
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only access these runtime fields.
    const context = {
      runtime: {
        botItems,
        getOrchestrationDb: () => db,
        bots: { list: () => [{ id: BOT.botId, name: 'Builder' }] },
        showAutomation: (id: string) => {
          const found = automations.find((a) => a.id === id)
          if (!found) {
            throw new Error('not found')
          }
          return found
        }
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

    return {
      context,
      refreshPr,
      listRegisteredWorktrees,
      listAutomations,
      addItem,
      getCache: () => cache,
      setCache: (next: PersistedState['githubCache']) => {
        cache = next
      }
    }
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
      message: expect.stringMatching(
        /Open worktree: file:\/nonexistent\/orca\/workspaces\/orca\/feat-child \(feat-child\) \[id:repo-1::\/nonexistent\/orca\/workspaces\/orca\/feat-child\][\s\S]*--force --reason/
      )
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

  it('excludes main checkouts, folder workspaces, non-worktree file paths, and already-removed worktrees', async () => {
    const mainPath = '/Users/dev/repos/orca'
    const folderPath = '/Users/dev/folders/scratch'
    const childPath = '/Users/dev/workspaces/orca/wt-open'
    const removedPath = '/Users/dev/workspaces/orca/wt-removed'
    const h = createHarness({
      registeredWorktrees: [
        {
          id: `repo-1::${mainPath}`,
          path: mainPath,
          branch: 'main',
          isMainWorktree: true
        },
        {
          id: 'folder:folder-1',
          path: folderPath,
          workspaceKind: 'folder-workspace',
          isMainWorktree: false
        },
        {
          id: `repo-1::${childPath}`,
          path: childPath,
          branch: 'fix/open',
          isMainWorktree: false
        }
      ]
    })

    const item = h.addItem('Excluded file refs', [
      { kind: 'file', ref: mainPath },
      { kind: 'file', ref: folderPath },
      { kind: 'file', ref: `${childPath}/README.md` },
      { kind: 'file', ref: '/tmp/notes.md' },
      { kind: 'file', ref: removedPath }
    ])

    await doneMethod.handler({ item: String(item.number) }, h.context)
    expect(store.getStatus(item.uid)).toBe('done')
  })

  it('matches cross-platform file:// URLs, literal % paths, and isolates cross-host twins via parseItemLink', async () => {
    const h = createHarness({
      registeredWorktrees: [
        {
          id: 'repo-win::C:\\Users\\Dev\\workspaces\\My Tree',
          path: 'C:\\Users\\Dev\\workspaces\\My Tree',
          branch: 'fix/win',
          isMainWorktree: false
        },
        {
          id: 'repo-wsl::\\\\wsl.localhost\\Ubuntu\\home\\dev\\My Tree',
          path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\My Tree',
          branch: 'fix/wsl',
          isMainWorktree: false
        },
        {
          id: 'repo-pct::/Users/dev/workspaces/100%25-ready',
          path: '/Users/dev/workspaces/100%25-ready',
          branch: 'fix/pct',
          isMainWorktree: false
        },
        {
          id: 'repo-ssh::/srv/remote-only/wt-ssh',
          path: '/srv/remote-only/wt-ssh',
          branch: 'fix/ssh',
          displayName: 'wt-ssh',
          isMainWorktree: false,
          hostId: 'ssh:box-1'
        },
        {
          id: 'repo-twin::/srv/shared/wt-twin',
          path: '/srv/shared/wt-twin',
          branch: 'fix/twin-local',
          displayName: 'wt-twin-local',
          isMainWorktree: false,
          hostId: 'local'
        },
        {
          id: 'repo-twin::/srv/shared/wt-twin',
          path: '/srv/shared/wt-twin',
          branch: 'fix/twin-ssh',
          displayName: 'wt-twin-ssh',
          isMainWorktree: false,
          hostId: 'ssh:box-1'
        }
      ]
    })

    // M2: real parseItemLink decodes URI-sourced file:// URLs once (including WSL UNC with spaces).
    const winItem = h.addItem('Windows file URL', [
      parseItemLink('file:///c:/Users/Dev/workspaces/My%20Tree/')
    ])
    await expect(
      doneMethod.handler({ item: String(winItem.number) }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      message: expect.stringMatching(/remove any open linked child worktrees/i)
    })

    const wslUriItem = h.addItem('Percent-encoded WSL UNC URL', [
      parseItemLink('file://wsl.localhost/Ubuntu/home/dev/My%20Tree')
    ])
    await expect(
      doneMethod.handler({ item: String(wslUriItem.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })

    // M2: plain filesystem paths preserve literal `%25` without URI decoding.
    const literalPctItem = h.addItem('Literal percent path', [
      parseItemLink('file:/Users/dev/workspaces/100%25-ready')
    ])
    await expect(
      doneMethod.handler({ item: String(literalPctItem.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })

    const encodedPctUriItem = h.addItem('Percent-encoded URI to literal % path', [
      parseItemLink('file:///Users/dev/workspaces/100%2525-ready')
    ])
    await expect(
      doneMethod.handler({ item: String(encodedPctUriItem.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })

    // M1: file://localhost/... and plain local links MUST NOT collide with an SSH-only checkout.
    const localhostRefToSshOnly = h.addItem('Localhost URL does not block SSH-only twin', [
      parseItemLink('file://localhost/srv/remote-only/wt-ssh/')
    ])
    await doneMethod.handler({ item: String(localhostRefToSshOnly.number) }, h.context)
    expect(store.getStatus(localhostRefToSshOnly.uid)).toBe('done')

    // M1: explicit host-qualified ref guards the matching SSH worktree without colliding with local twins.
    const sshExplicitItem = h.addItem('Host-qualified SSH worktree', [
      parseItemLink('ssh:box-1:/srv/remote-only/wt-ssh')
    ])
    await expect(
      doneMethod.handler({ item: String(sshExplicitItem.number) }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      message: expect.stringMatching(/wt-ssh · host:ssh:box-1/)
    })

    const localTwinItem = h.addItem('Local twin only blocks local host', [
      parseItemLink('/srv/shared/wt-twin')
    ])
    await expect(
      doneMethod.handler({ item: String(localTwinItem.number) }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      data: {
        openWork: {
          worktrees: [expect.objectContaining({ displayName: 'wt-twin-local', hostId: 'local' })]
        }
      }
    })
  })
})
