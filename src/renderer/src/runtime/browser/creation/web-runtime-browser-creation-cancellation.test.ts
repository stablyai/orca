// Drives the real desktop create path (createWebRuntimeSessionBrowserTabOnHost,
// for both streamed and client-hosted placement) with a synthetic RPC transport and store.
// Explicit staged closes go through closeWorkspaceBrowserTab, the funnel the
// tab strip X, keyboard close commands, and bulk closes all share. No real
// client, runtime, or host is contacted.
import { expect, it, vi } from 'vitest'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { WebRuntimeBrowserCreationFailureInfo } from './web-runtime-browser-creation-context'
import { storeState } from './web-runtime-browser-creation-test-harness'
import {
  H,
  captureProvisional,
  installRpc,
  lastProvisional,
  tabCloseCalls,
  tabClosePages
} from './web-runtime-browser-creation-test-harness-transport'
import {
  addRow,
  adoptInto,
  okCreate,
  removeWorkspace,
  runCreate,
  userCloseStaged
} from './web-runtime-browser-creation-test-harness-rows'
import { createWebRuntimeSessionBrowserTabOnHost } from './web-runtime-browser-creation'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { useAppStore } from '@/store/index'

const { createWorkspaceTabCloseCommands } =
  await import('@/lib/workspace/tabs/close/workspace-tab-close-commands')
const { dispatchWorkspaceTabCommand } = await import('@/lib/workspace/tabs/workspace-tab-commands')
const { applyRuntimeHostStatusSnapshot } =
  await import('@/store/slices/runtime-status/runtime-status-snapshot')
const { followWorkspaceSleep } =
  await import('@/components/sidebar/workspace-actions/sleep/workspace-sleep-follower')

it('P1: X, then same-create snapshot adoption, then create reply still cancels and closes the host page', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      adoptInto({ provisionalPageId: provisional, remotePageId: 'M' })
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(false)
  expect(materialized).toEqual([])
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  // The X sends no host close for a staged tab; checkpoint cleanup must
  // retire the adopted host page exactly once.
  expect(tabClosePages().filter((page) => page === 'M')).toEqual(['M'])
  expect(tabClosePages()).toEqual(['M'])
})

it('no X: adoption landing mid-RPC (host-minted id) still succeeds with no tabClose', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      adoptInto({ provisionalPageId: provisional, remotePageId: 'M' })
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(true)
  expect(materialized).toEqual(['M'])
  expect(failures).toEqual([])
  expect(tabCloseCalls()).toEqual([])
})

it('genuine user close mid-RPC still cancels and closes the host page', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
})

it('service failure: an adopted provisional page is closed by cleanup, not retained', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      // Host honoured the known-id and adoption cleared the staged flag,
      // but the RPC still answers failure (unknown outcome).
      // In-place on the live map like the closing-suite X test: the harness
      // reset replaces the map per test, so no cross-test row can leak.
      storeState().remoteBrowserPageHandlesByPageId[provisional] = {
        environmentId: 'env-1',
        remotePageId: provisional
      }
      throw Object.assign(new Error('host exploded'), { code: 'runtime_error' })
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'create', code: 'runtime_error' }])
  expect(tabClosePages()).toEqual([lastProvisional()])
})

it('frame-drawn settle checkpoint: settle discarding the staged row is not a user close', async () => {
  setFrameDrawnServerWorkspaces('env-1', new Set(['wt-1']))
  H.settleHook = () => {
    adoptInto({ provisionalPageId: lastProvisional(), remotePageId: 'M' })
  }
  installRpc(okCreate('M'))
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(true)
  expect(materialized).toEqual(['M'])
  expect(failures).toEqual([])
  expect(tabCloseCalls()).toEqual([])
})

it('post-materialization checkpoint: adoption during snapshot refresh is not a user close', async () => {
  H.refreshImpl = () => {
    adoptInto({ provisionalPageId: lastProvisional(), remotePageId: 'M' })
  }
  installRpc(okCreate('M'))
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(true)
  expect(materialized).toEqual(['M'])
  expect(failures).toEqual([])
  expect(tabCloseCalls()).toEqual([])
})

it('P1 frame-drawn: X before adoption still cancels at the first checkpoint', async () => {
  setFrameDrawnServerWorkspaces('env-1', new Set(['wt-1']))
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      adoptInto({ provisionalPageId: provisional, remotePageId: 'M' })
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
})

it('X then create RPC rejection: cleanup still retires the provisional page', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      throw Object.assign(new Error('host exploded'), { code: 'runtime_error' })
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'create', code: 'runtime_error' }])
  expect(tabClosePages()).toEqual([lastProvisional()])
})

it('X during snapshot refresh, then refresh throws: failure cleanup still retires the host page', async () => {
  let refreshes = 0
  H.refreshImpl = () => {
    refreshes += 1
    if (refreshes === 1) {
      // Rehome already pointed the staged handle at M; X closes it for real.
      userCloseStaged('M')
      throw Object.assign(new Error('snapshot exploded'), { code: 'runtime_error' })
    }
  }
  installRpc(okCreate('M'))
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'materialize', code: 'runtime_error' }])
  expect(tabClosePages()).toEqual(['M'])
})

it('initial navigation: X during the follow-up goto cancels at the post-navigation checkpoint', async () => {
  setFrameDrawnServerWorkspaces('env-1', new Set(['wt-1']))
  const controller = new AbortController()
  installRpc(async (args) => {
    if (args.method === 'browser.goto') {
      userCloseStaged(lastProvisional())
      return { ok: true, result: {} }
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate({
    url: 'https://example.com',
    waitForRegistration: true,
    initialNavigationSignal: controller.signal
  })
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
})

it('X then adoption, cleanup tabClose fails: cancel info is recorded and the recovery error surfaces', async () => {
  const failures: WebRuntimeBrowserCreationFailureInfo[] = []
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      adoptInto({ provisionalPageId: provisional, remotePageId: 'M' })
      return { ok: true, result: { browserPageId: 'M' } }
    }
    if (args.method === 'browser.tabClose' && args.params.page === 'M') {
      throw Object.assign(new Error('host exploded'), { code: 'runtime_error' })
    }
    return okCreate('M')(args)
  })
  await expect(
    createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: 'wt-1',
        environmentId: 'env-1',
        placementPreference: 'server',
        focusOnCreate: false,
        selectWorktree: false,
        url: 'about:blank',
        onFailure: (info) => failures.push(info)
      },
      'env-1'
    )
  ).rejects.toThrow('could not recover')
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
})

it('two concurrent creates: X on one does not cancel the other', async () => {
  const pending = new Map<string, (value: unknown) => void>()
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      return new Promise<unknown>((resolve) => {
        pending.set(provisional, resolve)
      })
    }
    return okCreate('unused')(args)
  })
  const createA = runCreate()
  const createB = runCreate()
  await vi.waitFor(() => {
    expect(pending.size).toBe(2)
  })
  const provisionals = [...pending.keys()]
  const provisionalA = provisionals[0]
  const provisionalB = provisionals[1]
  if (!provisionalA || !provisionalB) {
    throw new Error('expected two pending creates')
  }
  userCloseStaged(provisionalB)
  adoptInto({ provisionalPageId: provisionalB, remotePageId: 'M-B' })
  pending.get(provisionalB)?.({ ok: true, result: { browserPageId: 'M-B' } })
  adoptInto({ provisionalPageId: provisionalA, remotePageId: 'M-A' })
  pending.get(provisionalA)?.({ ok: true, result: { browserPageId: 'M-A' } })
  const [a, b] = await Promise.all([createA, createB])
  expect(a.result).toBe(true)
  expect(a.materialized).toEqual(['M-A'])
  expect(a.failures).toEqual([])
  expect(b.result).toBe(false)
  expect(b.failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages().filter((page) => page === 'M-A')).toEqual([])
  expect(tabClosePages().filter((page) => page === 'M-B')).toEqual(['M-B'])
})

it.each(['before', 'during'] as const)(
  'closing an adopted page %s its initial goto cancels the create',
  async (when) => {
    const refreshEntered = Promise.withResolvers<void>()
    const resumeRefresh = Promise.withResolvers<void>()
    const gotoEntered = Promise.withResolvers<void>()
    const finishGoto = Promise.withResolvers<void>()
    const closeEntered = Promise.withResolvers<void>()
    const finishClose = Promise.withResolvers<void>()
    H.refreshImpl = async () => {
      if (!storeState().browserPagesByWorkspace['ws-adopted']) {
        adoptInto({ provisionalPageId: lastProvisional(), remotePageId: 'adopted' })
        refreshEntered.resolve()
        if (when === 'before') {
          await resumeRefresh.promise
        }
      }
    }
    installRpc(async (args) => {
      if (args.method === 'browser.goto') {
        gotoEntered.resolve()
        if (when === 'during') {
          await finishGoto.promise
        }
        return { ok: true, result: {} }
      }
      if (args.method === 'session.tabs.close') {
        expect(args.params).toMatchObject({ worktree: 'id:wt-1', tabId: 'tab-ws-adopted' })
        closeEntered.resolve()
        await finishClose.promise
        removeWorkspace('ws-adopted')
        H.refreshImpl = undefined
        return { ok: true, result: {} }
      }
      return okCreate('adopted')(args)
    })
    const create = runCreate({
      url: 'https://example.com',
      waitForRegistration: true,
      initialNavigationSignal: new AbortController().signal
    })
    if (when === 'before') {
      await refreshEntered.promise
      createWorkspaceTabCloseCommands({
        worktreeId: 'wt-1',
        groupTabs: storeState().unifiedTabsByWorktree['wt-1'] ?? []
      }).closeItem('tab-ws-adopted')
    } else {
      await gotoEntered.promise
      expect(
        dispatchWorkspaceTabCommand({
          type: 'close',
          target: { kind: 'tab', worktreeId: 'wt-1', tabId: 'tab-ws-adopted' },
          skipEmptyCheck: true
        })
      ).toBe(true)
    }
    await closeEntered.promise
    resumeRefresh.resolve()
    const result = await create.finally(() => {
      finishGoto.resolve()
      finishClose.resolve()
    })
    expect(result).toEqual({
      result: false,
      materialized: [],
      failures: [{ stage: 'materialize', code: 'closed_before_open' }]
    })
    expect(H.rpcCalls.map((call) => call.method)).toEqual(
      when === 'before'
        ? ['browser.tabCreate', 'session.tabs.close']
        : ['browser.tabCreate', 'browser.goto', 'session.tabs.close']
    )
  }
)

it.each([
  { keepBrowserTabs: false, adopted: false },
  { keepBrowserTabs: true, adopted: false },
  { keepBrowserTabs: true, adopted: true },
  { keepBrowserTabs: false, adopted: true }
])(
  'sleep follower during create (keepBrowserTabs=$keepBrowserTabs, adopted=$adopted)',
  async ({ keepBrowserTabs, adopted }) => {
    const reply = Promise.withResolvers<unknown>()
    const entered = Promise.withResolvers<void>()
    // This host never learned the known page id: narrow the harness seed to a
    // screencast-only status so the create mints the page id itself.
    storeState().setRuntimeEnvironmentStatus('env-1', {
      status: {
        runtimeId: 'runtime-1',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: [BROWSER_SCREENCAST_RUNTIME_CAPABILITY]
      },
      checkedAt: 1
    })
    installRpc(async (args) => {
      if (args.method === 'browser.tabCreate') {
        expect(args.params.page).toBeUndefined()
        entered.resolve()
        return reply.promise
      }
      return okCreate('late')(args)
    })
    H.refreshImpl = async () => {
      if (tabClosePages().at(-1) !== 'late') {
        adoptInto({ provisionalPageId: 'late', remotePageId: 'late' })
        if (adopted) {
          await sleepWorkspace(keepBrowserTabs)
        }
      }
    }
    const create = runCreate()
    await entered.promise
    if (!adopted) {
      await sleepWorkspace(keepBrowserTabs)
    }
    reply.resolve({ ok: true, result: { browserPageId: 'late' } })
    if (keepBrowserTabs) {
      expect(await create).toEqual({ result: true, materialized: ['late'], failures: [] })
      expect(tabClosePages()).toEqual([])
      return
    }
    expect(await create).toEqual({
      result: false,
      materialized: [],
      failures: [{ stage: 'materialize', code: 'closed_before_open' }]
    })
    expect(tabClosePages()).toEqual(['late'])
    expect(storeState().browserTabsByWorktree['wt-1'] ?? []).toEqual([])
  }
)

async function sleepWorkspace(keepBrowserTabs: boolean): Promise<void> {
  followWorkspaceSleep({ worktreeId: 'wt-1', phase: 'started' }, { keepBrowserTabs })
  await followWorkspaceSleep({
    worktreeId: 'wt-1',
    phase: 'ended',
    slept: true,
    stoppedPtyIds: null,
    records: null
  })
}

function publishConnection(sequence: number, transport: 'ready' | 'disconnected'): void {
  const state = storeState()
  applyRuntimeHostStatusSnapshot(
    {
      environmentId: 'env-1',
      pairingRevision: 1,
      sequence,
      checkedAt: 1,
      verification: transport === 'ready' ? 'verified' : 'unavailable',
      transport,
      status: {
        runtimeId: 'runtime-1',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      }
    },
    useAppStore.getState,
    (entry) => state.setRuntimeEnvironmentStatus('env-1', entry)
  )
}

function closeFailure(code: string) {
  return { id: 'close', ok: false, error: { code, message: code } }
}

it.each([
  { sleepAfterClose: true, readyBeforeReply: false, overlap: 'none' },
  { sleepAfterClose: false, readyBeforeReply: true, overlap: 'none' },
  { sleepAfterClose: true, readyBeforeReply: true, overlap: 'same-ready' },
  { sleepAfterClose: true, readyBeforeReply: true, overlap: 'next-ready' }
] as const)(
  'settles the same close across sleep (late sleep=$sleepAfterClose, early ready=$readyBeforeReply, overlapping replay=$overlap)',
  async ({ sleepAfterClose, readyBeforeReply, overlap }) => {
    const hasEarlierReplay = overlap !== 'none'
    const gotoEntered = Promise.withResolvers<void>()
    const gotoReply = Promise.withResolvers<unknown>()
    const closeEntered = Promise.withResolvers<void>()
    const closeReply = Promise.withResolvers<unknown>()
    const replayReply = Promise.withResolvers<unknown>()
    const earlierReply = Promise.withResolvers<unknown>()
    const intents = () => storeState().clientHostedBrowserCloseIntentsByEnvironment
    const adoptedIntent = {
      worktreeId: 'wt-1',
      browserPageId: 'adopted',
      closedAt: expect.any(Number)
    }
    const earlierIntent = {
      worktreeId: 'wt-3',
      browserPageId: 'earlier',
      closedAt: expect.any(Number)
    }
    const keepRows = [
      {
        worktreeId: 'wt-2',
        workspaceId: 'ws-other-worktree',
        pageId: 'other-worktree',
        handle: {
          environmentId: 'env-1',
          remotePageId: 'adopted'
        }
      },
      {
        worktreeId: 'wt-2',
        workspaceId: 'ws-other-env',
        pageId: 'other-env',
        handle: {
          environmentId: 'env-2',
          remotePageId: 'adopted'
        }
      }
    ]
    keepRows.forEach(addRow)
    H.refreshImpl = async () => {
      if (tabCloseCalls().length === 0) {
        adoptInto({
          provisionalPageId: lastProvisional(),
          remotePageId: 'adopted',
          placement: {
            kind: 'client',
            browserHostClientId: 'client-1',
            browserHostGeneration: 1,
            pageHostGeneration: 1
          }
        })
      }
    }
    installRpc(async (request) => {
      if (request.method === 'browser.goto') {
        gotoEntered.resolve()
        return gotoReply.promise
      }
      if (request.method === 'browser.tabClose') {
        if (request.params.page === 'earlier') {
          return earlierReply.promise
        }
        const adoptedCloses = tabClosePages().filter((page) => page === 'adopted').length
        if (adoptedCloses === 1) {
          closeEntered.resolve()
          return closeReply.promise
        }
        return adoptedCloses === 2 ? replayReply.promise : closeFailure('selector_not_found')
      }
      return okCreate('adopted')(request)
    }, 'client')
    const materialized: string[] = []
    const create = runCreate({
      placementPreference: 'client',
      url: 'https://example.com',
      waitForRegistration: true,
      initialNavigationSignal: new AbortController().signal,
      onMaterialized: (id) => materialized.push(id)
    }).catch((error: unknown) => error)
    await gotoEntered.promise
    if (sleepAfterClose) {
      gotoReply.resolve({
        ok: false,
        error: { code: 'runtime_error', message: 'navigation failed' }
      })
      await closeEntered.promise
    }
    await sleepWorkspace(false)
    await closeEntered.promise
    gotoReply.resolve({ ok: true, result: {} })
    expect(tabClosePages()).toEqual(['adopted'])
    expect(intents()).toEqual({})
    publishConnection(1, 'disconnected')
    if (hasEarlierReplay) {
      storeState().recordClientHostedBrowserCloseIntents([
        { environmentId: 'env-1', worktreeId: 'wt-3', browserPageId: 'earlier' }
      ])
    }
    if (readyBeforeReply) {
      publishConnection(2, 'ready')
      if (hasEarlierReplay) {
        await vi.waitFor(() => expect(tabClosePages()).toEqual(['adopted', 'earlier']))
      } else {
        expect(tabClosePages()).toEqual(['adopted'])
      }
    }
    closeReply.resolve(closeFailure('runtime_unavailable'))
    expect(await create).toEqual(
      new Error('The paired runtime could not recover the failed browser creation.')
    )
    expect(materialized).toEqual([])
    expect(storeState().browserTabsByWorktree['wt-1'] ?? []).toEqual([])
    expect(intents()).toEqual({
      'env-1': hasEarlierReplay ? [earlierIntent, adoptedIntent] : [adoptedIntent]
    })
    let sequence = readyBeforeReply ? 3 : 2
    publishConnection(sequence++, 'ready')
    if (hasEarlierReplay) {
      expect(tabClosePages()).toEqual(['adopted', 'earlier'])
      // A fresh ready while the previous replay is in flight must not close its page twice.
      if (overlap === 'next-ready') {
        publishConnection(sequence++, 'disconnected')
        publishConnection(sequence++, 'ready')
      }
      earlierReply.resolve(closeFailure('browser_no_tab'))
    }
    const replayedPages = hasEarlierReplay
      ? ['adopted', 'earlier', 'adopted']
      : ['adopted', 'adopted']
    await vi.waitFor(() => expect(tabClosePages()).toEqual(replayedPages))
    if (hasEarlierReplay) {
      replayReply.resolve(closeFailure('runtime_unavailable'))
      // Wait for the replay to finish processing the refusal before sending another ready.
      await vi.waitFor(() => expect(intents()).toEqual({ 'env-1': [adoptedIntent] }))
      publishConnection(sequence++, 'ready')
      expect(tabClosePages()).toEqual(replayedPages)
      publishConnection(sequence++, 'disconnected')
      publishConnection(sequence++, 'ready')
      replayedPages.push('adopted')
    } else {
      replayReply.resolve({ id: 'close', ok: true, result: { closed: true } })
    }
    await vi.waitFor(() => expect(intents()).toEqual({}))
    publishConnection(sequence, 'ready')
    expect(tabCloseCalls()).toEqual(
      replayedPages.map((page) =>
        expect.objectContaining({
          selector: 'env-1',
          params: { worktree: page === 'earlier' ? 'id:wt-3' : 'id:wt-1', page }
        })
      )
    )
    for (const { pageId, handle } of keepRows) {
      expect(storeState().remoteBrowserPageHandlesByPageId[pageId]).toEqual(handle)
    }
  }
)

it('sleep without a pending create consumes the reconnect that beat its close reply', async () => {
  addRow({
    worktreeId: 'wt-1',
    workspaceId: 'ws-adopted',
    pageId: 'page-adopted',
    handle: { environmentId: 'env-1', remotePageId: 'adopted', restoredClientHosted: true }
  })
  const closeReply = Promise.withResolvers<unknown>()
  installRpc(async () =>
    tabCloseCalls().length === 1 ? closeReply.promise : { ok: true, result: { closed: true } }
  )
  await sleepWorkspace(false)
  await vi.waitFor(() => expect(tabClosePages()).toEqual(['adopted']))
  publishConnection(1, 'disconnected')
  publishConnection(2, 'ready')
  expect(tabClosePages()).toEqual(['adopted'])
  closeReply.resolve(closeFailure('runtime_unavailable'))
  await vi.waitFor(() => {
    expect(tabClosePages()).toEqual(['adopted', 'adopted'])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment).toEqual({})
  })
  expect(storeState().browserTabsByWorktree['wt-1'] ?? []).toEqual([])
})

it.each([
  { placement: 'client', adopted: true, initialClose: 'runtime_unavailable', replays: true },
  { placement: 'client', adopted: true, initialClose: 'success', replays: false },
  { placement: 'client', adopted: true, initialClose: 'browser_tab_not_found', replays: false },
  { placement: 'client', adopted: true, initialClose: 'browser_no_tab', replays: false },
  { placement: 'client', adopted: true, initialClose: 'selector_not_found', replays: false },
  { placement: 'server', adopted: true, initialClose: 'runtime_unavailable', replays: false },
  { placement: 'client', adopted: false, initialClose: 'runtime_unavailable', replays: false }
] as const)(
  'sleep and reconnect ($placement, adopted=$adopted, close=$initialClose)',
  async ({ placement, adopted, initialClose, replays }) => {
    const createEntered = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<unknown>()
    const failures: WebRuntimeBrowserCreationFailureInfo[] = []
    const materialized: string[] = []
    let connected = false
    installRpc(async (request) => {
      if (request.method === 'browser.tabCreate') {
        captureProvisional(request)
        createEntered.resolve()
        return reply.promise
      }
      if (request.method === 'browser.tabClose' && !connected && initialClose !== 'success') {
        return { id: 'close', ok: false, error: { code: initialClose, message: initialClose } }
      }
      return okCreate('adopted')(request)
    }, placement)
    if (adopted) {
      H.refreshImpl = async () => {
        if (tabCloseCalls().length > 0) {
          return
        }
        adoptInto({
          provisionalPageId: lastProvisional(),
          remotePageId: 'adopted',
          placement:
            placement === 'client'
              ? {
                  kind: 'client',
                  browserHostClientId: 'client-1',
                  browserHostGeneration: 1,
                  pageHostGeneration: 1
                }
              : { kind: 'server' }
        })
        await sleepWorkspace(false)
      }
    }
    const create = createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: 'wt-1',
        placementPreference: placement,
        focusOnCreate: false,
        selectWorktree: false,
        onFailure: (info) => failures.push(info),
        onMaterialized: (id) => materialized.push(id)
      },
      'env-1'
    ).catch((error: unknown) => error)
    await createEntered.promise
    if (!adopted) {
      await sleepWorkspace(false)
    }
    const browserPageId = adopted ? 'adopted' : lastProvisional()
    reply.resolve({ ok: true, result: { browserPageId } })
    const result = await create
    // The store replaces its root object on every write, so capture no
    // snapshot across awaits; every read below goes to the live state.
    const intents = () => storeState().clientHostedBrowserCloseIntentsByEnvironment
    if (replays) {
      expect(intents()).toEqual({
        'env-1': [{ worktreeId: 'wt-1', browserPageId: 'adopted', closedAt: expect.any(Number) }]
      })
    } else {
      expect(intents()).toEqual({})
    }
    if (initialClose === 'success') {
      expect(result).toBe(false)
    } else {
      expect(result).toEqual(
        new Error('The paired runtime could not recover the failed browser creation.')
      )
    }
    expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
    expect(materialized).toEqual([])
    expect(storeState().browserTabsByWorktree['wt-1'] ?? []).toEqual([])
    const expectedClose = {
      method: 'browser.tabClose',
      selector: 'env-1',
      params: { worktree: 'id:wt-1', page: browserPageId }
    }
    expect(tabCloseCalls()).toEqual([expect.objectContaining(expectedClose)])

    connected = true
    storeState().runtimeStatusByEnvironmentId.delete('env-1')
    const ready = {
      environmentId: 'env-1',
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      verification: 'verified',
      transport: 'ready',
      status: {
        runtimeId: 'runtime-1',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      }
    } as const
    applyRuntimeHostStatusSnapshot(ready, useAppStore.getState, () => {})
    await vi.waitFor(() => expect(intents()).toEqual({}))
    storeState().runtimeStatusByEnvironmentId.delete('env-1')
    applyRuntimeHostStatusSnapshot({ ...ready, sequence: 2 }, useAppStore.getState, () => {})
    expect(tabCloseCalls()).toEqual(
      Array.from({ length: replays ? 2 : 1 }, () => expect.objectContaining(expectedClose))
    )
  }
)
