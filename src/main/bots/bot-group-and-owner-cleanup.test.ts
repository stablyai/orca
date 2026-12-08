import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBotOwnerMatcher } from '../../shared/bots/bot-homes'
import type { Bot } from '../../shared/bot-types'
import { normalizeFolderWorkspaces } from '../../shared/folder-workspaces/folder-workspaces'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { WorkspaceBotOwner } from '../../shared/worktree/types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { releaseBotHomeOwners } from '../runtime/workspaces/metadata/release-bot-home-owners'
import * as botChatSession from './bot-chat-session'
import { BotController } from './bot-controller'
import { createBotGroup, deleteBotGroup } from './bot-group-membership'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'
import { localBotHomeFilesystem } from './bot-home'
import { removeBotGroupHomeFolder, resolveBotGroupHomeFolder } from './bot-home-workspace'
import * as botMailChat from './bot-mail-chat'
import { botOwnerOf } from './bot-workspace-place'

const tempDirs: string[] = []
const disposables: { dispose: () => void }[] = []

afterEach(() => {
  vi.restoreAllMocks()
  disposables.splice(0).forEach((item) => item.dispose())
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('bot group disk cleanup and botOwner release invariants', () => {
  it('removes group-<slug> folders on deleteBotGroup and createBotGroup rollback while refusing escapes and bot homes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-bot-groups-'))
    tempDirs.push(root)
    const botsRoot = join(root, 'bots')
    const outsideDir = join(root, 'outside')
    const botHome = join(botsRoot, 'group-imposter')
    mkdirSync(outsideDir, { recursive: true })
    mkdirSync(botHome, { recursive: true })
    writeFileSync(join(botHome, 'bot.json'), '{"id":"bot-1"}')

    const fsDeps = { botsRoot: () => botsRoot, filesystem: localBotHomeFilesystem }
    expect(resolveBotGroupHomeFolder(botsRoot, '../outside')).toBeNull()
    expect(resolveBotGroupHomeFolder(botsRoot, 'group-a/../../outside')).toBeNull()
    expect(resolveBotGroupHomeFolder(botsRoot, 'not-a-group')).toBeNull()
    expect(await removeBotGroupHomeFolder(fsDeps, '../outside')).toBe(false)
    expect(existsSync(outsideDir)).toBe(true)
    expect(await removeBotGroupHomeFolder(fsDeps, 'group-imposter')).toBe(false)
    expect(existsSync(botHome)).toBe(true)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test bot supplies only fields read by createGroupHome/createBotGroup.
    const bot = {
      id: 'bot-1',
      name: 'Nova',
      hostId: 'local',
      folder: 'nova',
      folderWorkspaceId: 'fw-nova',
      agent: 'codex'
    } as Bot
    const groupsDb = new OrchestrationDb(':memory:')
    disposables.push({ dispose: () => groupsDb.close() })
    const groupStore = new BotGroupStore(groupsDb.db)
    const deletedWorkspaces: string[] = []
    const deleteFolderWorkspace = (id: string) => {
      deletedWorkspaces.push(id)
      return Promise.resolve()
    }
    const stubStore = {
      getBots: () => [bot],
      saveBot: vi.fn(),
      removeBot: vi.fn(),
      getProjectGroups: () => [{ id: 'pg-bots', name: 'Bots', parentPath: botsRoot }],
      createProjectGroup: vi.fn(),
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: vi.fn(),
      getSettings: () => ({ botsEnabled: true })
    }
    const controller = new BotController({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store implements only methods createGroupHome uses.
      getStore: () => stubStore as unknown as RuntimeStore,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: ({ folderPath }) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and folderPath are read.
        Promise.resolve({
          id: `fw-${folderPath.split('/').at(-1)}`,
          folderPath
        } as FolderWorkspace),
      deleteFolderWorkspace,
      deleteBotAutomations: vi.fn(),
      botsRoot: () => botsRoot,
      slackIconsRoot: () => join(root, 'slack-icons'),
      filesystem: localBotHomeFilesystem
    })

    const home = await controller.createGroupHome('Ops Crew', 'codex')
    const groupDir = join(botsRoot, home.folder)
    expect(existsSync(groupDir)).toBe(true)
    groupStore.put({
      id: 'grp-1',
      name: 'Ops Crew',
      hostId: 'local',
      revision: 1,
      ...home,
      members: [],
      replyMode: { kind: 'mentions' },
      createdAt: 1
    })
    const groupsRuntimeStub = {
      store: groupStore,
      queues: new Map<string, Promise<void>>(),
      changed: vi.fn(),
      untrackHomeFolderId: vi.fn(),
      runtime: { bots: controller, deleteFolderWorkspace }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteBotGroup/createBotGroup read only these members.
    const groupsRuntime = groupsRuntimeStub as unknown as BotGroupRuntime

    await deleteBotGroup(groupsRuntime, 'grp-1')
    expect(deletedWorkspaces).toContain(home.folderWorkspaceId)
    expect(existsSync(groupDir)).toBe(false)

    vi.spyOn(botChatSession, 'startBotSession').mockResolvedValue('sess-member-1')
    vi.spyOn(botMailChat, 'closeMemberChat').mockResolvedValue(undefined)
    let createdDir = ''
    vi.spyOn(controller, 'createGroupHome').mockImplementationOnce(async (name, agent) => {
      const allocated = await BotController.prototype.createGroupHome.call(controller, name, agent)
      createdDir = join(botsRoot, allocated.folder)
      expect(existsSync(createdDir)).toBe(true)
      return allocated
    })
    vi.spyOn(groupStore, 'put').mockImplementationOnce(() => {
      throw new Error('disk_full')
    })
    await expect(
      createBotGroup(groupsRuntime, { name: 'Rollback Room', botIds: ['bot-1'] })
    ).rejects.toThrow('disk_full')
    expect(createdDir).not.toBe('')
    expect(existsSync(createdDir)).toBe(false)
  })

  it('releases handed-over vs created botOwner stamps for local and remote bots and hides released stamps', () => {
    const wtCreated = 'repo-1::/work/wt-created'
    const wtHanded = 'repo-1::/work/wt-handed'
    const wtRemote = 'repo-1::/work/wt-remote'
    const wtLive = 'repo-1::/work/wt-live'
    const meta = (instanceId: string, botOwner: WorkspaceBotOwner): WorktreeMeta => ({
      instanceId,
      hostId: 'local',
      displayName: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 1,
      lastActivityAt: 1,
      botOwner
    })
    const metas: Record<string, WorktreeMeta> = {
      [wtCreated]: meta('i1', { installationId: 'inst-local', botId: 'bot-dead', how: 'created' }),
      [wtHanded]: meta('i2', {
        installationId: 'inst-local',
        botId: 'bot-dead',
        how: 'handed-over'
      }),
      [wtRemote]: meta('i3', {
        installationId: 'inst-remote',
        botId: 'bot-remote',
        how: 'created'
      }),
      [wtLive]: meta('i4', { installationId: 'inst-local', botId: 'bot-live', how: 'created' })
    }
    const folders: FolderWorkspace[] = [
      {
        id: 'folder-handed',
        projectGroupId: 'pg-1',
        name: 'Handed',
        folderPath: '/work/folder-handed',
        connectionId: null,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 1,
        lastActivityAt: 1,
        botOwner: { installationId: 'inst-local', botId: 'bot-dead', how: 'handed-over' },
        createdAt: 1,
        updatedAt: 1
      }
    ]
    const storeStub = {
      getRepos: () => [{ id: 'repo-1', path: '/repo-1', connectionId: null }],
      getBots: () => [{ id: 'bot-live', folderWorkspaceId: 'fw-live' }],
      getAllWorktreeMeta: () => metas,
      getWorktreeMeta: (id: string) => metas[id],
      setWorktreeMeta: (target: { id: string }, update: Partial<WorktreeMeta>) =>
        (metas[target.id] = { ...metas[target.id], ...update }),
      getFolderWorkspaces: () => folders,
      getFolderWorkspace: (id: string) => folders.find((f) => f.id === id),
      updateFolderWorkspace: (id: string, update: { botOwner?: WorkspaceBotOwner }) => {
        const found = folders.find((f) => f.id === id)
        if (found && 'botOwner' in update) {
          found.botOwner = update.botOwner
        }
        return found ?? null
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store implements only methods exercised here.
    const store = storeStub as unknown as RuntimeStore

    releaseBotHomeOwners({
      store,
      releasedLineageKeys: new Set([folderWorkspaceKey('fw-dead')]),
      botId: 'bot-dead',
      ownInstallationId: 'inst-local'
    })
    expect(metas[wtHanded].botOwner).toBeUndefined()
    expect(folders[0].botOwner).toBeUndefined()
    expect(metas[wtLive].botOwner).toEqual({
      installationId: 'inst-local',
      botId: 'bot-live',
      how: 'created'
    })
    expect(metas[wtCreated].botOwner).toEqual({
      installationId: 'inst-local',
      botId: 'bot-dead',
      how: 'created',
      released: true
    })

    expect(
      botOwnerOf(store, { workspaceId: wtRemote }, { ownInstallationId: 'inst-local' })
    ).toEqual({
      kind: 'bot',
      installationId: 'inst-remote',
      botId: 'bot-remote',
      how: 'created'
    })
    releaseBotHomeOwners({
      store,
      releasedLineageKeys: new Set(),
      homeInstallationId: 'inst-remote',
      botId: 'bot-remote',
      ownInstallationId: 'inst-local'
    })
    const expectedRemote = {
      installationId: 'inst-remote',
      botId: 'bot-remote',
      how: 'created' as const,
      released: true as const
    }
    expect(metas[wtRemote].botOwner).toEqual(expectedRemote)
    expect(
      botOwnerOf(store, { workspaceId: wtRemote }, { ownInstallationId: 'inst-local' })
    ).toBeNull()
    const matchRemote = createBotOwnerMatcher([
      { botId: 'bot-remote', hostId: 'local', installationId: 'inst-remote' }
    ])
    expect(matchRemote({ botOwner: metas[wtRemote].botOwner, hostId: 'local' })).toBeUndefined()
    const reloaded = normalizeFolderWorkspaces(
      [{ ...folders[0], botOwner: expectedRemote }],
      [
        {
          id: 'pg-1',
          name: 'Demo',
          parentPath: '/work',
          connectionId: null,
          parentGroupId: null,
          tabOrder: 0,
          isCollapsed: false,
          color: '#000000',
          createdFrom: 'manual',
          createdAt: 1,
          updatedAt: 1
        }
      ]
    )
    expect(reloaded[0]?.botOwner).toEqual(expectedRemote)
  })
})
