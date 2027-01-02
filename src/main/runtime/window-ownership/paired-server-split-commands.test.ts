import { afterEach, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { RuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '#shared/workspace-layout/published-layout/layout-intents-capability'
import { publishWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import {
  build,
  testContext
} from '#shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '#shared/workspace-layout/workspace-layout-commands'
import type { LayoutCommand } from '#shared/workspace-layout/workspace-layout-command-types'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../orca-runtime'
import type { RemoteLayoutUpstreamCallbacks } from '../workspace-layout/remote-server-layout-client'
import { resolveBrowserTargetOwnerWindowKey } from './browser-target-window-owner'
import { forgetServersExcept } from '../workspace-layout/remote-server-removed-servers'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'

const ENV = 'wsl:Ubuntu'
const HOST = toRuntimeExecutionHostId(ENV)
const WS = 'repo-1::/home/me/app'
const REMOTE_WS = composeWorktreeHostIdentity(HOST, WS)

const status = (pureClient: boolean): RuntimeHostStatusSnapshot => ({
  environmentId: ENV,
  pairingRevision: 1,
  sequence: 1,
  checkedAt: 1,
  verification: 'verified',
  transport: 'ready',
  status: {
    runtimeId: 'server',
    rendererGraphEpoch: 0,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    capabilities: pureClient
      ? [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY]
      : [LAYOUT_INTENTS_RUNTIME_CAPABILITY]
  }
})

let dispose = (): void => {}
afterEach(() => dispose())

/** A server's workspace with three tabs, two of them in a second window. */
async function twoWindowsOnOneServerWorkspace() {
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getWorkspaceSession: () => getDefaultWorkspaceSession() })
  )
  const live = new Set([MAIN_WINDOW_KEY])
  let disconnected = false
  runtime.parts.window.windowOwnership.setPorts({
    windows: {
      ...createNoopWindowOwnershipPorts().windows,
      isLive: (key) => live.has(key),
      isReady: (key) => live.has(key),
      openWindow: ({ windowKey }) => Boolean(live.add(windowKey)),
      closeWindow: (key) => void live.delete(key),
      waitUntilReady: async (key) => live.has(key),
      listRegisteredWindowKeys: () => [...live]
    }
  })

  const context = testContext()
  const create = { type: 'createTerminalTab', workspace: WS } as const
  const built = build(context, [create, create, create])
  let model = built.model
  const serverTabs = built.results.map((result) => result.tabId!)
  const published = () => publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
  let seq = 1
  let upstream: RemoteLayoutUpstreamCallbacks | undefined
  let onStatus: (snapshot: RuntimeHostStatusSnapshot) => void = () => {}
  const sent: LayoutCommand[] = []
  const respond = (result: object): void =>
    upstream?.onResponse({ id: 'sub', ok: true, result, _meta: { runtimeId: 'server' } })
  dispose = runtime.parts.layout.remoteServerLayouts.attachTransport({
    isManuallyDisconnected: () => disconnected,
    getInitialStatuses: () => [status(true)],
    getStatus: () => status(true),
    onStatusChanged: (listener) => {
      onStatus = listener
      return () => {}
    },
    subscribeLayout: async (_environmentId, callbacks) => {
      upstream = callbacks
      respond({
        type: 'snapshot',
        epoch: 'e',
        seq,
        workspaces: [{ key: WS, layout: published() }]
      })
      return { close: () => {} }
    },
    applyLayout: async (_environmentId, command) => {
      sent.push(command)
      const applied = applyLayoutCommand(model, command, context)
      if (!applied.ok) {
        return applied
      }
      model = applied.model
      seq += 1
      const workspaces = [{ key: WS, change: 'layout', layout: published() }]
      respond({ type: 'records', epoch: 'e', seq, workspaces })
      return { ok: true, result: applied.result, frameSeq: seq }
    }
  })
  await Promise.resolve()

  const [mainTab, tabA, tabB] = serverTabs.map(toWebTerminalSurfaceTabId)
  const { groups } = runtime.parts.window.windowOwnership
  const item = { kind: 'tab', hostId: HOST, workspaceKey: WS } as const
  const cause = { cause: 'user' } as const
  const opened = await groups.claimTab({ ...item, tabId: tabA! }, 'new-window', cause)
  if (!opened.ok) {
    throw new Error(opened.code)
  }
  const { windowKey } = opened
  await groups.claimTab({ ...item, tabId: tabB! }, { windowKey }, cause)
  const groupOf = (tabId: string) =>
    model.workspaces[WS]!.groups.find((group) => group.tabOrder.includes(tabId))!.id
  sent.length = 0
  return {
    layouts: runtime.parts.layout.remoteServerLayouts,
    windowKey,
    sent,
    tabs: { main: mainTab!, a: tabA!, b: tabB! },
    serverTabs: { main: serverTabs[0]!, a: serverTabs[1]!, b: serverTabs[2]! },
    mainGroup: groupOf(serverTabs[0]!),
    group: groupOf(serverTabs[1]!),
    ownerOfGroup: (groupId: string) => groups.ownerOfGroup(REMOTE_WS, groupId),
    isWindowOpen: (key: string) => live.has(key),
    retireThenCommit: async (manualDisconnect: boolean) => {
      disconnected = manualDisconnect
      onStatus({ ...status(true), retired: true, verification: 'blocked' })
      groups.noteLayoutCommitted()
      await runtime.parts.window.windowOwnership.reconcileMembershipNow()
    },
    connectServer: (environmentId: string) => onStatus({ ...status(true), environmentId }),
    retireServer: (environmentId: string) =>
      onStatus({ ...status(true), environmentId, retired: true, verification: 'blocked' }),
    serversReadForBrowserTab: (tabId: string) => {
      const read = vi.spyOn(runtime.parts.layout.remoteServerLayouts, 'readWorkspace')
      resolveBrowserTargetOwnerWindowKey(runtime, { worktreeId: WS, tabId })
      return read.mock.calls.map(([workspace]) => workspace)
    },
    loseLayoutSupport: () => onStatus(status(false)),
    send: (
      from: string | undefined,
      command: Parameters<typeof runtime.parts.layout.applyLayoutCommand>[0]
    ) => runtime.parts.layout.splitWorkspaces.applyClient(command, from, undefined)
  }
}

it('splits and moves tabs of a server workspace from the window that draws them', async () => {
  const { windowKey, sent, tabs, serverTabs, group, mainGroup, ownerOfGroup, send } =
    await twoWindowsOnOneServerWorkspace()

  const split = await send(windowKey, {
    type: 'splitGroup',
    workspace: REMOTE_WS,
    tabId: tabs.b,
    besideGroupId: group,
    direction: 'right'
  })
  expect(split).toMatchObject({ ok: true })
  expect(sent.at(-1)).toMatchObject({ type: 'splitGroup', workspace: WS, tabId: serverTabs.b })
  expect(split.ok && ownerOfGroup(split.result.groupId!)).toBe(windowKey)

  const moved = await send(windowKey, {
    type: 'moveTab',
    workspace: REMOTE_WS,
    tabId: tabs.b,
    toGroupId: group,
    index: 0
  })
  expect(moved).toMatchObject({ ok: true })
  expect(sent.at(-1)).toMatchObject({ type: 'moveTab', workspace: WS, tabId: serverTabs.b })

  const inMain = await send(MAIN_WINDOW_KEY, {
    type: 'createEmptyGroup',
    workspace: REMOTE_WS,
    groupId: 'main-new',
    split: { besideGroupId: mainGroup, direction: 'right' }
  })
  expect(inMain).toMatchObject({ ok: true })
  expect(ownerOfGroup('main-new')).toBe(MAIN_WINDOW_KEY)
})

it("never changes another window's groups, nor a server's layout for a caller without a window", async () => {
  const { windowKey, sent, tabs, group, mainGroup, loseLayoutSupport, send } =
    await twoWindowsOnOneServerWorkspace()
  const splitBeside = (besideGroupId: string) =>
    ({
      type: 'splitGroup',
      workspace: REMOTE_WS,
      tabId: tabs.a,
      besideGroupId,
      direction: 'right'
    }) as const
  const moveTo = (tabId: string, toGroupId: string) =>
    ({ type: 'moveTab', workspace: REMOTE_WS, tabId, toGroupId, index: 0 }) as const

  const hidden = { ok: false, code: 'group_not_found' }
  expect(await send('other-window', splitBeside(group))).toEqual({
    ok: false,
    code: 'window_not_owned'
  })
  expect(await send(windowKey, splitBeside(mainGroup))).toEqual(hidden)
  expect(await send(windowKey, moveTo(tabs.a, mainGroup))).toEqual(hidden)
  expect(await send(windowKey, moveTo(tabs.main, mainGroup))).toEqual(hidden)
  expect(await send(MAIN_WINDOW_KEY, moveTo(tabs.b, group))).toEqual(hidden)

  const refused = { ok: false, code: 'host_not_owned' }
  expect(await send(undefined, splitBeside(group))).toEqual(refused)
  loseLayoutSupport()
  expect(await send(MAIN_WINDOW_KEY, moveTo(tabs.main, mainGroup))).toEqual({
    ok: false,
    code: 'workspace_not_found'
  })
  expect(sent).toEqual([])
})

it.each([
  ['keeps a popped-out window across a layout commit when pairing again', false],
  ['closes a popped-out window across a layout commit on Disconnect', true]
])('%s', async (_, manualDisconnect) => {
  const { windowKey, group, ownerOfGroup, isWindowOpen, retireThenCommit } =
    await twoWindowsOnOneServerWorkspace()
  await retireThenCommit(manualDisconnect)
  expect(ownerOfGroup(group)).toBe(manualDisconnect ? MAIN_WINDOW_KEY : windowKey)
  expect(isWindowOpen(windowKey)).toBe(!manualDisconnect)
})

it.each([0, 3])(
  'looks for a browser tab only on connected servers, with %i others waiting to reconnect',
  async (waiting) => {
    const { connectServer, retireServer, serversReadForBrowserTab } =
      await twoWindowsOnOneServerWorkspace()
    connectServer('connected')
    for (let index = 0; index < waiting; index += 1) {
      connectServer(`waiting-${index}`)
      retireServer(`waiting-${index}`)
    }
    expect(serversReadForBrowserTab('unknown-tab')).toEqual([
      composeWorktreeHostIdentity(toRuntimeExecutionHostId('connected'), WS),
      REMOTE_WS
    ])
  }
)

it('keeps a server connected after the saved list was read, and drops it once retired and removed', async () => {
  const { layouts, connectServer, retireServer } = await twoWindowsOnOneServerWorkspace()
  const added = toRuntimeExecutionHostId('added')
  const streamed: string[] = []
  connectServer('added')
  layouts.subscribeForWindow({
    environmentId: 'added',
    subscriptionId: 'main-added',
    windowKey: MAIN_WINDOW_KEY,
    emit: (frame) => void streamed.push(frame.type)
  })
  await forgetServersExcept(layouts, (id) => id === ENV)
  expect(streamed).toEqual(['snapshot'])
  expect(layouts.hasWorkspace(composeWorktreeHostIdentity(added, WS))).toBe(true)

  retireServer('added')
  expect(layouts.isPureClientHost(added)).toBe(true)
  await forgetServersExcept(layouts, (id) => id === ENV)
  expect(layouts.isPureClientHost(added)).toBe(false)
})
