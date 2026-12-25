import { describe, expect, it, vi, onTestFinished } from 'vitest'
import * as z from 'zod'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { applyWorkspaceLayoutRecordChange } from '../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { PublishedWorkspaceLayout } from '../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { eraseRpcMethods, type RpcContext, type RpcMethod } from '../runtime/rpc/core'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { setupMainOwnedWorkspace } from '../runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import { runtimeBotGroups } from './bot-group-runtime'

let sessionCounter = 0
vi.mock('./bot-chat-session', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  startBotSession: async (_runtime: unknown, _bot: unknown, opts?: { sessionId?: string }) =>
    opts?.sessionId ?? `bot-group-member-test-${++sessionCounter}`
}))
vi.mock('./bot-group-member-chat-names', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  nameBotGroupMemberChats: async () => {}
}))

const MOBILE_CALLER: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const BotGroupNewThreadReply = z.object({ threadId: z.string().min(1) })
const BotGroupCreateReply = z.object({
  group: z.object({ id: z.string().min(1), folderWorkspaceId: z.string().min(1) })
})

const BOT: Bot = {
  id: 'bot-scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'fw-bot-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'scout-home',
  createdAt: 0,
  updatedAt: 0
}

const ERASED_BOT_GROUP_METHODS = eraseRpcMethods(BOT_GROUP_METHODS)

function findMethod(name: string): RpcMethod {
  const method = ERASED_BOT_GROUP_METHODS.find((entry) => entry.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  return method
}

async function setupGroupHost() {
  const fixture = await setupMainOwnedWorkspace()
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())

  const folders = new Map<string, FolderWorkspace>()
  const registerFolder = (id: string, name: string): FolderWorkspace => {
    const folder: FolderWorkspace = {
      id,
      projectGroupId: 'bots',
      name,
      folderPath: `/bots/group-${id}`,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    }
    folders.set(id, folder)
    return folder
  }

  Object.assign(fixture.runtime.requireStore(), {
    getFolderWorkspace: (id: string) => folders.get(id),
    getFolderWorkspaces: () => [...folders.values()]
  })

  let homeCounter = 0
  Object.assign(fixture.runtime, {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    getExistingOrchestrationDbForReceipts: () => db,
    notifyBotGroupsChanged: () => {},
    bots: {
      enabled: () => true,
      assertEnabled: () => {},
      listen: () => () => {},
      list: () => [BOT],
      createGroupHome: async (name: string) => {
        const id = `fw-group-${++homeCounter}`
        registerFolder(id, name)
        return { folder: `group-${id}`, folderWorkspaceId: id }
      }
    }
  })

  const frames: WorkspaceLayoutStreamEvent[] = []
  const sub = fixture.runtime.subscribeWorkspaceLayouts((event) => frames.push(event))
  onTestFinished(() => sub.unsubscribe())
  const base = new Map(sub.snapshot.map(({ key, layout }) => [key, layout]))

  const liveLayouts = (): Map<string, PublishedWorkspaceLayout> => {
    const held = new Map(base)
    for (const frame of frames) {
      if (frame.type === 'records') {
        for (const change of frame.workspaces) {
          const next = applyWorkspaceLayoutRecordChange(held.get(change.key), change)
          if (next) {
            held.set(change.key, next)
          } else {
            held.delete(change.key)
          }
        }
      } else if (frame.type === 'removed') {
        held.delete(frame.key)
      } else {
        held.set(frame.key, frame.layout)
      }
    }
    return held
  }

  const persistedRoomEntities = (workspace: string): string[] => {
    const session = fixture.session()
    const loaded = loadWorkspaceLayoutWithoutReport('local', session, nameBasedLoadContext())
    const layout = loaded.layout.workspaces[workspace]
    if (!layout) {
      return []
    }
    const byId = new Map(layout.tabs.map((tab) => [tab.id, tab]))
    return layout.groups.flatMap((group) =>
      group.tabOrder.flatMap((id) => {
        const tab = byId.get(id)
        return tab?.kind === 'room' ? [tab.entityId] : []
      })
    )
  }

  const callRpc = async (
    name: string,
    params: unknown,
    caller: RpcCallerIdentity
  ): Promise<unknown> => {
    const method = findMethod(name)
    const parsed = method.params ? method.params.parse(params) : undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot-group handlers read only runtime and caller from RpcContext.
    const ctx = { runtime: fixture.runtime, caller } as unknown as RpcContext
    return method.handler(parsed, ctx)
  }

  const seedExistingGroup = (id = 'group-existing', openMainRoomTab = false) => {
    const folder = registerFolder(`fw-${id}`, 'Ops Crew')
    const group: BotGroup = {
      id,
      name: 'Ops Crew',
      hostId: 'local',
      revision: 1,
      folder: `group-${id}`,
      folderWorkspaceId: folder.id,
      createdAt: 1,
      replyMode: { kind: 'bot', botId: BOT.id },
      members: [{ botId: BOT.id, sessionId: `bot-group-member-${id}` }]
    }
    const groups = runtimeBotGroups(fixture.runtime)
    groups.store.put(group)
    const workspace = folderWorkspaceKey(group.folderWorkspaceId)
    return {
      group,
      workspace,
      openMain: async () => {
        if (openMainRoomTab) {
          await fixture.runtime.applyLayoutCommand({
            type: 'openRoomTab',
            workspace,
            tabId: `tab-${id}`,
            botGroupId: id
          })
        }
      }
    }
  }

  return { fixture, callRpc, liveLayouts, persistedRoomEntities, seedExistingGroup }
}

describe('bot group topic tab sync across mobile and desktop', () => {
  it('syncs a mobile-created topic tab live, persists it across restart, and keeps closed topics closed', async () => {
    const { fixture, callRpc, liveLayouts, persistedRoomEntities, seedExistingGroup } =
      await setupGroupHost()
    const seeded = seedExistingGroup('group-live', true)
    await seeded.openMain()

    const first = BotGroupNewThreadReply.parse(
      await callRpc('bots.groups.newThread', { groupId: seeded.group.id }, MOBILE_CALLER)
    )

    const liveTabs = liveLayouts().get(seeded.workspace)?.tabs ?? []
    expect(liveTabs.filter((tab) => tab.kind === 'room').map((tab) => tab.entityId)).toEqual([
      seeded.group.id,
      first.threadId
    ])
    expect(persistedRoomEntities(seeded.workspace)).toEqual([seeded.group.id, first.threadId])

    const firstTab = fixture
      .session()
      .unifiedTabs?.[seeded.workspace]?.find((tab) => tab.entityId === first.threadId)
    expect(firstTab).toBeDefined()
    const closed = await fixture.runtime.applyLayoutCommand({
      type: 'closeTabs',
      workspace: seeded.workspace,
      tabIds: [firstTab!.id]
    })
    expect(closed.ok).toBe(true)

    const second = BotGroupNewThreadReply.parse(
      await callRpc('bots.groups.newThread', { groupId: seeded.group.id }, MOBILE_CALLER)
    )
    expect(persistedRoomEntities(seeded.workspace)).toEqual([seeded.group.id, second.threadId])
  })

  it('opens the original room before a mobile-created topic tab when the workspace has no tabs yet', async () => {
    const { callRpc, persistedRoomEntities, seedExistingGroup } = await setupGroupHost()
    const seeded = seedExistingGroup('group-unvisited', false)

    const { threadId } = BotGroupNewThreadReply.parse(
      await callRpc('bots.groups.newThread', { groupId: seeded.group.id }, MOBILE_CALLER)
    )

    expect(persistedRoomEntities(seeded.workspace)).toEqual([seeded.group.id, threadId])
  })

  it('opens the original room tab when mobile creates a new bot group', async () => {
    const { callRpc, persistedRoomEntities } = await setupGroupHost()

    const { group } = BotGroupCreateReply.parse(
      await callRpc('bots.groups.create', { name: 'Mobile Crew', botIds: [BOT.id] }, MOBILE_CALLER)
    )

    expect(persistedRoomEntities(folderWorkspaceKey(group.folderWorkspaceId))).toEqual([group.id])
  })
})
