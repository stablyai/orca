// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { TerminalPaneLayoutNode } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalPaneMountedController } from '../../mounting/use-terminal-pane-lifecycle-stage'

// happy-dom has no canvas, so xterm cannot open; the mounted panes are all this test reads.
vi.mock('@/lib/pane-manager/pane-lifecycle', async (importOriginal) => {
  const actual: object = await importOriginal()
  return { ...actual, openTerminal: () => {} }
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/store/index', async () => ({
  useAppStore: (await import('@/store/testing/app-store-test-fixture')).createTestStore()
}))

const { useAppStore: store } = await import('@/store/index')
const { PaneManager } = await import('@/lib/pane-manager/pane-manager')
const { drawTabsFromMain } = await import('@/store/slices/tabs/tabs-drawn-from-main.test-fixture')
const { openWorkspaceLayoutFrameSync } =
  await import('@/runtime/workspace-layout/frames/workspace-layout-frame-sync')
const { layoutApplyTestTransport } =
  await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
const { holdTabPaneTree } =
  await import('@/runtime/workspace-layout/intents/layout-owner-pane-tree-holds')
const { setFrameDrawnServerWorkspaces } =
  await import('@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set')
const { seedTwoGroupState, REPO, WT } =
  await import('@/runtime/workspace-layout/frames/switchon-one-commit.test-fixture')
const { replayTerminalLayout } = await import('../terminal-layout-replay')
const { useLayoutOwnerPaneTree } = await import('./use-layout-owner-pane-tree')

const SERVER = 'env-1'
const KEPT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const MOVED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const DESTINATION = '33333333-3333-4333-8333-333333333333'
const leaf = (leafId: string): TerminalPaneLayoutNode => ({ type: 'leaf', leafId })

let root: HTMLElement
let manager: InstanceType<typeof PaneManager>
let main: Awaited<ReturnType<typeof drawTabsFromMain>>
let serverFrames: ReturnType<typeof openWorkspaceLayoutFrameSync> | undefined
let release: (() => void) | undefined

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  root = document.body.appendChild(document.createElement('div'))
})

afterEach(() => {
  cleanup()
  release?.()
  serverFrames?.close()
  serverFrames = undefined
  main.close()
  manager.destroy()
  setFrameDrawnServerWorkspaces(SERVER, new Set())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function mountSourceTab(paired: boolean) {
  const pty = (name: string) => (paired ? toRemoteRuntimePtyId(name, SERVER) : name)
  seedTwoGroupState(store)
  store.setState((state) => ({
    terminalLayoutsByTabId: {
      ...state.terminalLayoutsByTabId,
      t1: {
        root: { type: 'split', direction: 'vertical', first: leaf(KEPT), second: leaf(MOVED) },
        activeLeafId: KEPT,
        expandedLeafId: null,
        ptyIdsByLeafId: { [KEPT]: pty('kept'), [MOVED]: pty('moved') }
      },
      t3: {
        root: leaf(DESTINATION),
        activeLeafId: DESTINATION,
        expandedLeafId: null,
        ptyIdsByLeafId: { [DESTINATION]: pty('destination') }
      }
    }
  }))
  main = await drawTabsFromMain(store)
  if (paired) {
    const hostId = `runtime:${SERVER}` as const
    store.setState((state) => ({
      repos: state.repos.map((repo) => ({ ...repo, executionHostId: hostId })),
      worktreesByRepo: {
        [REPO]: state.worktreesByRepo[REPO]!.map((worktree) => ({ ...worktree, hostId }))
      }
    }))
    setFrameDrawnServerWorkspaces(SERVER, new Set([WT]))
    serverFrames = openWorkspaceLayoutFrameSync(store, {
      target: { kind: 'local' },
      positionKey: SERVER,
      subscribeParams: { environmentId: SERVER },
      draws: () => (key) => key === WT
    })
    serverFrames.start()
    await main.settle()
  }
  manager = new PaneManager(root, { linkOpenHint: () => '' })
  replayTerminalLayout(manager, store.getState().terminalLayoutsByTabId.t1!, false)
  const transports = new Map(
    manager.getPanes().map((pane) => {
      const ptyId = pty(pane.leafId === KEPT ? 'kept' : 'moved')
      return [pane.id, { getPtyId: () => ptyId }]
    })
  )
  const closePaneLocally = vi.fn()
  renderHook(() => {
    const restoredLayout = store((state) => state.terminalLayoutsByTabId.t1!)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every controller field the hook reads.
    useLayoutOwnerPaneTree({
      closePaneLocally,
      expandedPaneIdRef: { current: null },
      isolatedPaneKey: null,
      managerRef: { current: manager },
      paneTransportsRef: { current: transports },
      setTabLayout: store.getState().setTabLayout,
      suppressLayoutPersistRef: { current: false },
      terminalManager: manager,
      restoredLayout,
      tabId: 't1',
      worktreeId: WT
    } as unknown as TerminalPaneMountedController)
  })
  return { pty, closePaneLocally }
}

const mountedLeaves = () => manager.getPanes().map((pane) => pane.leafId)

it.each([
  ['a paired server', true],
  ["this window's main", false]
])('drops a pane %s moved into a tab whose frame shows later', async (_owner, paired) => {
  const { pty, closePaneLocally } = await mountSourceTab(paired)
  // This window's own command on the destination keeps its tree from frames until it is answered.
  release = holdTabPaneTree('t3')

  await act(async () => {
    const reply = await layoutApplyTestTransport.call({
      command: {
        type: 'movePaneToTab',
        workspace: WT,
        tabId: 't1',
        leafId: MOVED,
        expectedPtyId: pty('moved'),
        targetTabId: 't3',
        targetLeafId: DESTINATION,
        side: 'right'
      }
    })
    expect(reply.ok).toBe(true)
    await main.settle()
  })
  expect(store.getState().terminalLayoutsByTabId.t1?.root).toEqual(leaf(KEPT))
  // Nothing drawn shows where the pane went yet, so its live terminal stays.
  expect(mountedLeaves()).toEqual([KEPT, MOVED])

  await act(async () => {
    release?.()
    await main.settle()
  })
  expect(store.getState().terminalLayoutsByTabId.t3?.ptyIdsByLeafId?.[MOVED]).toBe(pty('moved'))
  expect(mountedLeaves()).toEqual([KEPT])
  expect(closePaneLocally).not.toHaveBeenCalled()
})
