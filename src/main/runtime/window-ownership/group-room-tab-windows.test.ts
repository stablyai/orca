// Main's side of opening a bot group's room while other windows hold its tab or its home: the real
// ownership service and the real `layout.apply` routing over an in-memory layout.
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  build,
  testContext
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { LayoutContext } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { RuntimeSplitWorkspaces } from './runtime-split-workspace-layout'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS = folderWorkspaceKey('room-home')
const WS_ID = workspaceIdentityOf(HOST, WS)
const ROOMS = [
  { room: 'the original room', roomId: 'group-1' },
  { room: 'a thread', roomId: 'thread-1' }
]

/** Main: the real ownership service and the real `layout.apply` routing over an in-memory layout. */
function main(roomId?: string) {
  const context = testContext()
  let model: WorkspaceLayoutModel = build(context, [
    { type: 'createTerminalTab', workspace: WS },
    ...(roomId
      ? [
          { type: 'openRoomTab' as const, workspace: WS, botGroupId: roomId, tabId: 'room-tab' },
          { type: 'createTerminalTab' as const, workspace: WS }
        ]
      : [])
  ]).model
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const focused: string[] = []
  const apply = (
    command: Parameters<typeof applyLayoutCommand>[1],
    visibility?: LayoutContext['visibility']
  ) => {
    const applied = applyLayoutCommand(model, command, { ...context, visibility })
    if (!applied.ok) {
      return { ok: false as const, code: applied.code }
    }
    model = applied.model
    return { ok: true as const, result: applied.result }
  }
  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => live.has(key),
      isReady: (key) => live.has(key),
      openWindow: (request) => (live.add(request.windowKey), true),
      waitUntilReady: async (key) => live.has(key),
      destroyWindow: (key) => void live.delete(key),
      closeWindow: (key) => void live.delete(key),
      focusWindow: (key) => (focused.push(key), true),
      requestRelease: async (_key, request) => ({ transferId: request.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live]
    },
    ptys: { movePtyToWindow: () => true, bindPtyToWindow: () => {}, clearPtyHolder: () => {} },
    layout: {
      publishOwnerChange: () => {},
      readWorkspace: (ws) => model.workspaces[ws.slice(ws.indexOf('|') + 1)],
      hasLayoutPartition: () => true,
      applyInCommit: async (_ws, command, commit, visibility) => {
        const applied = applyLayoutCommand(model, command, { ...context, visibility })
        if (!applied.ok) {
          return { ok: false, code: applied.code }
        }
        if (applied.model !== model) {
          if (!commit(applied.result, applied.model.workspaces[WS])) {
            return { ok: false, code: 'group_set_changed' }
          }
          model = applied.model
        }
        return { ok: true, result: applied.result }
      }
    },
    persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
    catalog: {
      getMembershipInput: () => ({ rows: [wt(WS, 'repo')] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set([WS_ID])
      }),
      hasProject: () => true,
      findWorkspaceRow: () => ({ exists: true, isArchived: false }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  }
  const service = new WindowOwnershipService(ports)
  service.groups.resolveLayoutWorkspace = () => WS_ID
  /** As the runtime's `applyLayoutCommand`: routed first, then placed for a sender with no window. */
  const applyLayout: ConstructorParameters<typeof RuntimeSplitWorkspaces>[0]['apply'] = async (
    command,
    run
  ) => {
    if (command.type === 'renameTabs') {
      throw new Error('No room open renames tabs')
    }
    return (
      (await split.route(command, run)) ??
      apply(command, split.withOwnerPlacement(command, run).visibility)
    )
  }
  const split: RuntimeSplitWorkspaces = new RuntimeSplitWorkspaces({
    ownership: service,
    sessionHostOf: () => HOST,
    readPartition: () => ({ layout: model }) as never,
    resolveWorkspace: () => WS_ID,
    apply: applyLayout
  })
  const layout = () => model.workspaces[WS]!
  return {
    service,
    split,
    applyLayout,
    focused,
    layout,
    roomTabs: () => layout().tabs.flatMap((tab) => (tab.kind === 'room' ? [tab.id] : [])),
    popOut: async (tabId: string) => {
      const popped = await service.groups.claimTab(
        { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId },
        'new-window',
        { cause: 'user' }
      )
      if (!popped.ok) {
        throw new Error(popped.code)
      }
      focused.length = 0
      return popped.windowKey
    },
    moveHome: async () => {
      const claimed = await service.claim(
        { kind: 'workspace', hostId: HOST, workspaceKey: WS },
        'new-window',
        { cause: 'user' }
      )
      if (!claimed.ok) {
        throw new Error(claimed.code)
      }
      focused.length = 0
      return claimed.windowKey
    }
  }
}

const openRoom = (roomId: string, tabId: string) => ({
  type: 'openRoomTab' as const,
  workspace: WS,
  tabId,
  botGroupId: roomId
})

describe.each(ROOMS)('opening $room', ({ roomId }) => {
  it('from a window (M1) answers with the tab another window shows', async () => {
    const host = main(roomId)
    const tabWindow = await host.popOut('room-tab')

    const reply = await host.split.applyClient(
      openRoom(roomId, 'again'),
      MAIN_WINDOW_KEY,
      undefined
    )

    expect(reply).toEqual({ ok: true, result: { tabId: 'room-tab' } })
    expect(host.roomTabs()).toEqual(['room-tab'])
    // The sender selects this tab in its window, which is where main looks its owner up.
    expect(host.service.groups.ownerOfTab(WS_ID, 'room-tab')).toBe(tabWindow)
  })

  it('from a tab window answers with the tab the home window shows', async () => {
    const host = main(roomId)
    const terminal = host.layout().tabs.find((tab) => tab.kind !== 'room')!.id
    const tabWindow = await host.popOut(terminal)

    const reply = await host.split.applyClient(openRoom(roomId, 'again'), tabWindow, undefined)

    expect(reply).toEqual({ ok: true, result: { tabId: 'room-tab' } })
    expect(host.roomTabs()).toEqual(['room-tab'])
  })

  it('beside a group leaves no empty group when another window shows it', async () => {
    const host = main(roomId)
    await host.popOut('room-tab')
    const groups = host.layout().groups.map((group) => group.id)
    const home = host.layout().groups.find((group) => !group.tabOrder.includes('room-tab'))!

    const reply = await host.split.applyClient(
      {
        ...openRoom(roomId, 'again'),
        groupId: 'new-group',
        split: { besideGroupId: home.id, direction: 'right' }
      },
      MAIN_WINDOW_KEY,
      undefined
    )

    expect(reply).toEqual({ ok: true, result: { tabId: 'room-tab' } })
    expect(host.layout().groups.map((group) => group.id)).toEqual(groups)
  })

  it.each(['this window', 'another window'])(
    'for a bot (M1b) adds no tab and raises nothing, its home held by %s',
    async (home) => {
      const host = main(roomId)
      if (home === 'another window') {
        await host.moveHome()
      }
      await host.popOut('room-tab')

      await host.applyLayout(openRoom(roomId, 'from-bot'))

      expect(host.roomTabs()).toEqual(['room-tab'])
      expect(host.focused).toEqual([])
    }
  )

  it('from a phone or the CLI adds no tab and raises nothing', async () => {
    const host = main(roomId)
    await host.popOut('room-tab')

    const reply = await host.split.applyClient(openRoom(roomId, 'phone'), undefined, undefined)

    expect(reply).toEqual({ ok: true, result: { tabId: 'room-tab' } })
    expect(host.roomTabs()).toEqual(['room-tab'])
    expect(host.focused).toEqual([])
  })

  it.each(['this window', 'another window'])(
    'for a bot draws one tab when none is open, its home held by %s',
    async (home) => {
      const host = main()
      if (home === 'another window') {
        await host.moveHome()
      }

      await host.applyLayout(openRoom(roomId, 'from-bot'))

      expect(host.roomTabs()).toEqual(['from-bot'])
      expect(host.focused).toEqual([])
    }
  )
})
