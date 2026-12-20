import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { setupMainOwnedWorkspace } from '../runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import * as botMailChat from './bot-mail-chat'
import { createBotGroup, updateBotGroup } from './bot-group-membership'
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

const BOT_SCOUT: Bot = {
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

const BOT_PILOT: Bot = {
  ...BOT_SCOUT,
  id: 'bot-pilot',
  name: 'Pilot',
  folder: 'pilot',
  folderWorkspaceId: 'fw-bot-pilot',
  chatSessionId: 'pilot-home'
}

afterEach(() => {
  vi.restoreAllMocks()
})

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
    getFolderWorkspaces: () => [...folders.values()],
    updateFolderWorkspace: (id: string, updates: Partial<FolderWorkspace>) => {
      const existing = folders.get(id)
      if (!existing) {
        return null
      }
      const next: FolderWorkspace = { ...existing, ...updates }
      folders.set(id, next)
      return next
    }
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
      list: () => [BOT_SCOUT, BOT_PILOT],
      createGroupHome: async (name: string) => {
        const id = `fw-group-${++homeCounter}`
        registerFolder(id, name)
        return { folder: `group-${id}`, folderWorkspaceId: id }
      }
    }
  })

  return { fixture, folders, groups: runtimeBotGroups(fixture.runtime) }
}

describe('bot group home folder name sync', () => {
  it('initializes the group home folder workspace name on createBotGroup (including CJK)', async () => {
    const { folders, groups } = await setupGroupHost()

    const group = await createBotGroup(groups, {
      name: '手游项目部',
      botIds: [BOT_SCOUT.id]
    })

    expect(group.name).toBe('手游项目部')
    expect(folders.get(group.folderWorkspaceId)?.name).toBe('手游项目部')
  })

  it('syncs the home folder workspace name on rename without passing folderPath', async () => {
    const { fixture, folders, groups } = await setupGroupHost()
    const created = await createBotGroup(groups, { name: 'a', botIds: [BOT_SCOUT.id] })
    const initialPath = folders.get(created.folderWorkspaceId)?.folderPath
    expect(initialPath).toBe(`/bots/group-${created.folderWorkspaceId}`)

    const updateSpy = vi.spyOn(fixture.runtime, 'updateFolderWorkspace')
    const updated = await updateBotGroup(groups, {
      groupId: created.id,
      revision: created.revision,
      name: '手游项目部'
    })

    expect(updated.name).toBe('手游项目部')
    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).toHaveBeenCalledWith(created.folderWorkspaceId, { name: '手游项目部' })
    const [, updatesArg] = updateSpy.mock.calls[0]
    expect('folderPath' in updatesArg).toBe(false)
    expect(folders.get(created.folderWorkspaceId)?.name).toBe('手游项目部')
    expect(folders.get(created.folderWorkspaceId)?.folderPath).toBe(initialPath)
  })

  it('does not overwrite a manually renamed folder workspace when only replyMode changes', async () => {
    const { fixture, folders, groups } = await setupGroupHost()
    const created = await createBotGroup(groups, { name: 'Ops Crew', botIds: [BOT_SCOUT.id] })
    await fixture.runtime.updateFolderWorkspace(created.folderWorkspaceId, {
      name: 'Custom Folder Label'
    })

    const updateSpy = vi.spyOn(fixture.runtime, 'updateFolderWorkspace')
    const updated = await updateBotGroup(groups, {
      groupId: created.id,
      revision: created.revision,
      replyMode: { kind: 'mentions' }
    })

    expect(updated.replyMode).toEqual({ kind: 'mentions' })
    expect(updateSpy).not.toHaveBeenCalled()
    expect(folders.get(created.folderWorkspaceId)?.name).toBe('Custom Folder Label')
  })

  it('logs a warning and keeps the committed rename and joining sessions when folder sync fails', async () => {
    const { fixture, groups } = await setupGroupHost()
    const created = await createBotGroup(groups, { name: 'a', botIds: [BOT_SCOUT.id] })

    const syncError = new Error('transient folder sync failure')
    const updateSpy = vi
      .spyOn(fixture.runtime, 'updateFolderWorkspace')
      .mockRejectedValueOnce(syncError)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const closeSpy = vi.spyOn(botMailChat, 'closeMemberChat').mockResolvedValue(undefined)

    const saved = await updateBotGroup(groups, {
      groupId: created.id,
      revision: created.revision,
      name: '手游项目部',
      botIds: [BOT_SCOUT.id, BOT_PILOT.id]
    })

    expect(saved.name).toBe('手游项目部')
    expect(saved.members.map((member) => member.botId)).toEqual([BOT_SCOUT.id, BOT_PILOT.id])
    expect(groups.store.get(created.id).name).toBe('手游项目部')
    expect(groups.store.get(created.id).members.map((member) => member.botId)).toEqual([
      BOT_SCOUT.id,
      BOT_PILOT.id
    ])
    expect(updateSpy).toHaveBeenCalledWith(created.folderWorkspaceId, { name: '手游项目部' })
    expect(warnSpy).toHaveBeenCalledWith(
      '[bot-groups] could not sync group home folder name',
      syncError
    )
    expect(closeSpy).not.toHaveBeenCalled()
  })
})
