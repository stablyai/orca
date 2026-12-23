// @vitest-environment happy-dom
// A group room whose tab, or whose whole home, another desktop window holds. The renderer's room
// open and main's ownership and layout commands are the real ones; only the IPC between them is not.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/bot-group'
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
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { RuntimeSplitWorkspaces } from '../../../main/runtime/window-ownership/runtime-split-workspace-layout'
import { WindowOwnershipService } from '../../../main/runtime/window-ownership/window-ownership'
import type { WindowOwnershipPorts } from '../../../main/runtime/window-ownership/window-ownership-ports'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { setWindowOwnershipSnapshot } from './workspace/ownership/window-ownership-client'
import { openBotGroupRoom } from './bot-group-catalog'

const HOST = LOCAL_EXECUTION_HOST_ID
const FOLDER_ID = 'room-home'
const WS = folderWorkspaceKey(FOLDER_ID)
const WS_ID = workspaceIdentityOf(HOST, WS)
const group: BotGroup = {
  id: 'group-1',
  name: 'Release crew',
  hostId: HOST,
  revision: 1,
  createdAt: 1,
  folder: 'release-crew',
  folderWorkspaceId: FOLDER_ID,
  replyMode: { kind: 'mentions' },
  members: [],
  threads: []
}

/** Main: the real ownership service and the real `layout.apply` routing over an in-memory layout. */
function main() {
  const context = testContext()
  let model: WorkspaceLayoutModel = build(context, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'openRoomTab', workspace: WS, botGroupId: group.id, tabId: 'room-tab' }
  ]).model
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const focused: string[] = []
  const apply = (command: Parameters<typeof applyLayoutCommand>[1], visibility?: never) => {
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
  const split: RuntimeSplitWorkspaces = new RuntimeSplitWorkspaces({
    ownership: service,
    sessionHostOf: () => HOST,
    readPartition: () => ({ layout: model }) as never,
    resolveWorkspace: () => WS_ID,
    apply: async (command, run) =>
      (await split.route(command, run)) ?? apply(command, run?.visibility as never)
  })
  const layout = () => model.workspaces[WS]!
  return {
    /** A command main itself sends, as `applyLayoutCommand` runs it for a sender with no window. */
    applyFromMain: async (command: Parameters<typeof applyLayoutCommand>[1]) => {
      const run = split.withOwnerPlacement(command as never, undefined)
      return (await split.route(command as never, run)) ?? apply(command, run.visibility as never)
    },
    service,
    split,
    focused,
    layout,
    roomTabs: () => layout().tabs.filter((tab) => tab.kind === 'room'),
    /** What window `key` is sent of the workspace: the tabs of the groups it draws. */
    tabsOf: (key: string) => {
      const share = service.shareOf(key, WS_ID)
      const drawn = layout().groups.filter(
        (g) => share.kind === 'all' || (share.kind === 'groups' && share.groupIds.has(g.id))
      )
      const ids = new Set(drawn.flatMap((g) => g.tabOrder))
      return { groups: drawn, tabs: layout().tabs.filter((tab) => ids.has(tab.id)) }
    }
  }
}

const select = vi.fn(async () => ({ ok: true as const }))
const openBot = vi.fn(async () => ({ ok: true as const }))

/** Window A, the main window: its store holds only what main sends it. */
function windowA(host: ReturnType<typeof main>) {
  Object.assign(window, {
    api: {
      ownership: { windowKey: MAIN_WINDOW_KEY, windowKind: 'main', select, openBot },
      runtime: {
        call: async ({ method, params }: { method: string; params: { command: never } }) => ({
          id: 'rpc',
          ok: true,
          result:
            method === 'layout.apply'
              ? await host.split.applyClient(params.command, MAIN_WINDOW_KEY, undefined)
              : {}
        })
      }
    }
  })
  setWindowOwnershipSnapshot(host.service.claimsSnapshot(), { hydrated: true })
  const mine = host.tabsOf(MAIN_WINDOW_KEY)
  useAppStore.setState({
    fetchFolderWorkspaces: async () => {},
    folderWorkspaces: [makeFolderWorkspace({ id: FOLDER_ID })],
    unifiedTabsByWorktree: {
      [WS]: mine.tabs.map((tab, index) => ({
        id: tab.id,
        entityId: tab.entityId,
        groupId: mine.groups.find((g) => g.tabOrder.includes(tab.id))!.id,
        worktreeId: WS,
        contentType: tab.kind,
        label: tab.kind,
        customLabel: null,
        color: null,
        sortOrder: index,
        createdAt: 1
      }))
    },
    groupsByWorktree: {
      [WS]: mine.groups.map((g) => ({
        id: g.id,
        worktreeId: WS,
        activeTabId: g.tabOrder[0]!,
        tabOrder: [...g.tabOrder]
      }))
    },
    activeGroupIdByWorktree: mine.groups[0] ? { [WS]: mine.groups[0].id } : {}
  } as never)
}

const initial = useAppStore.getState()
beforeEach(() => vi.clearAllMocks())
afterEach(() => useAppStore.setState(initial, true))

it('M1: a room popped out into a tab window is not opened a second time', async () => {
  const host = main()
  const popped = await host.service.groups.claimTab(
    { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: 'room-tab' },
    'new-window',
    { cause: 'user' }
  )
  expect(popped.ok).toBe(true)
  windowA(host)
  expect(useAppStore.getState().unifiedTabsByWorktree[WS]!.map((tab) => tab.id)).not.toContain(
    'room-tab'
  )
  host.focused.length = 0

  await openBotGroupRoom(group, group.id, group.name, undefined, undefined, 'shown')

  expect(host.roomTabs().map((tab) => tab.id)).toEqual(['room-tab'])
  expect(popped.ok && host.focused).toContain(popped.ok && popped.windowKey)
})

it('M1: a room main opens for a bot is not opened a second time either', async () => {
  const host = main()
  await host.service.groups.claimTab(
    { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: 'room-tab' },
    'new-window',
    { cause: 'user' }
  )

  host.focused.length = 0

  // What `openGroupRoomTabs` sends: no group and no window.
  await host.applyFromMain({
    type: 'openRoomTab',
    workspace: WS,
    tabId: 'from-bot',
    botGroupId: group.id
  })

  expect(host.roomTabs().map((tab) => tab.id)).toEqual(['room-tab'])
  // Nobody asked to see it, so no window comes forward.
  expect(host.focused).toEqual([])
})

it('M2: a room whose home another window holds is opened there', async () => {
  const host = main()
  const claimed = await host.service.claim(
    { kind: 'workspace', hostId: HOST, workspaceKey: WS },
    'new-window',
    { cause: 'user' }
  )
  expect(claimed.ok).toBe(true)
  windowA(host)

  // Today this refuses: main only raises the owner window, and nothing opens the room or says why.
  await openBotGroupRoom(group, group.id, group.name).catch(() => {})

  expect(openBot).toHaveBeenCalledWith(
    expect.objectContaining({ target: { kind: 'groupRoom', roomId: group.id } })
  )
})
