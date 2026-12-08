import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { createBotOwnerMatcher } from '../../shared/bots/bot-homes'
import type { Bot } from '../../shared/bot-types'
import { normalizeFolderWorkspaces } from '../../shared/folder-workspaces/folder-workspaces'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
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
import type { BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'
import * as botMailChat from './bot-mail-chat'
import { BotSalvageStore, salvageFileIo, salvageStoreFile } from './bot-memory-salvage-store'
import { botOwnerOf } from './bot-workspace-place'
import { teammateTabListKey } from './team-share/teammate-rules'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs supply only fields read by the unit under test.
const stub = <T>(value: unknown): T => value as T
const tempDirs: string[] = []
const disposables: { dispose: () => void }[] = []
const mkTemp = (p: string) => {
  const dir = mkdtempSync(join(tmpdir(), p))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  disposables.splice(0).forEach((d) => d.dispose())
  tempDirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

describe('bot deletion & group cleanup invariants', () => {
  it('clears bot-items holds, owed attachments, open items, and PR watches atomically', () => {
    const store = BotItemsStore.open(':memory:')
    disposables.push(store)
    const upRoot = `/tmp/orca-uploads/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}`
    const seed = (botId: string, pr: string, upId: string, s: string) => {
      const actor: BotItemBotActor = { kind: 'bot', botId, chatId: `c-${botId}` }
      const { uid } = store.add(
        {
          ownerBotId: botId,
          chatId: actor.chatId,
          source: { kind: 'home', title: null },
          title: botId,
          status: 'working',
          links: [
            { kind: 'dispatch', ref: `d-${s}` },
            { kind: 'pr', ref: pr },
            { kind: 'automation', ref: `a-${s}` },
            { kind: 'file', ref: `/w/${s}/a.ts` }
          ]
        },
        actor
      )
      store.ownerComment(uid, 'Att', { kind: 'owner' }, [
        { path: `${upRoot}/${upId}/a.png`, name: 'a.png', bytes: 10 }
      ])
      store.prWatchArm({
        botId,
        prSubject: pr,
        itemUid: uid,
        chatId: actor.chatId,
        lastEventId: 1,
        now: 100
      })
      return uid
    }
    const liveUp = '22222222-2222-4222-8222-222222222222'
    const deadUid = seed('bot-dead', 'acme/app#42', '11111111-1111-4111-8111-111111111111', 'dead')
    const liveUid = seed('bot-live', 'acme/app#99', liveUp, 'live')
    const q = {
      dispatches: ['d-dead', 'd-live'],
      prs: ['acme/app#42', 'acme/app#99'],
      automations: ['a-dead', 'a-live'],
      worktreePaths: ['/w/dead', '/w/live']
    }
    expect(store.forgetBot('bot-dead', 500)).toEqual({
      closedItems: 1,
      clearedOwedMail: 1,
      deletedPrWatches: true
    })
    expect(store.activeCleanupHolds(q)).toMatchObject({
      dispatches: ['d-live'],
      prs: ['acme/app#99'],
      automations: ['a-live'],
      heldWorktreePaths: ['/w/live']
    })
    expect(store.owedCommentAttachmentUploads(upRoot)).toEqual([liveUp])
    expect(store.prWatchByPr('acme/app#42')).toEqual([])
    expect(store.prWatchByPr('acme/app#99')).toHaveLength(1)
    expect(store.get(deadUid)?.status).toBe('canceled')
    expect(store.get(liveUid)?.status).toBe('working')
  })

  it('removes group-<slug> folders on delete/rollback while preserving escapes, bot homes, and shared paths', async () => {
    const root = mkTemp('orca-bot-groups-')
    const botsRoot = join(root, 'bots')
    const dirs = [
      join(root, 'outside'),
      join(botsRoot, 'group-imposter'),
      join(botsRoot, 'group-shared')
    ]
    dirs.forEach((dir) => mkdirSync(dir, { recursive: true }))
    writeFileSync(join(dirs[1], 'bot.json'), '{"id":"bot-1"}')
    const fsDeps = {
      botsRoot: () => botsRoot,
      filesystem: localBotHomeFilesystem,
      getStore: () =>
        stub<RuntimeStore>({
          getFolderWorkspaces: () => [{ id: 'fw-other', folderPath: dirs[2], connectionId: null }],
          getRepos: () => []
        })
    }
    expect(resolveBotGroupHomeFolder(botsRoot, '../outside')).toBeNull()
    expect(resolveBotGroupHomeFolder(botsRoot, 'group-a/../../outside')).toBeNull()
    expect(resolveBotGroupHomeFolder(botsRoot, 'not-a-group')).toBeNull()
    expect(await removeBotGroupHomeFolder(fsDeps, '../outside')).toBe(false)
    expect(await removeBotGroupHomeFolder(fsDeps, 'group-imposter')).toBe(false)
    expect(await removeBotGroupHomeFolder(fsDeps, 'group-shared', 'fw-deleted')).toBe(false)
    expect(dirs.every((d) => existsSync(d))).toBe(true)

    const bot = stub<Bot>({
      id: 'bot-1',
      name: 'Nova',
      hostId: 'local',
      folder: 'nova',
      folderWorkspaceId: 'fw-nova',
      agent: 'codex'
    })
    const groupsDb = new OrchestrationDb(':memory:')
    disposables.push({ dispose: () => groupsDb.close() })
    const groupStore = new BotGroupStore(groupsDb.db)
    const deletedWs: string[] = []
    const deleteFolderWorkspace = (id: string) => Promise.resolve(void deletedWs.push(id))
    const noop = vi.fn()
    const ctrlStore = stub<RuntimeStore>({
      getBots: () => [bot],
      saveBot: noop,
      removeBot: noop,
      getProjectGroups: () => [{ id: 'pg-bots', name: 'Bots', parentPath: botsRoot }],
      createProjectGroup: noop,
      getFolderWorkspaces: () => [],
      getRepos: () => [],
      updateFolderWorkspace: noop,
      getSettings: () => ({ botsEnabled: true })
    })
    const controller = new BotController(
      stub({
        getStore: () => ctrlStore,
        createFolderWorkspace: ({ folderPath }: { folderPath: string }) =>
          Promise.resolve(
            stub<FolderWorkspace>({ id: `fw-${folderPath.split('/').at(-1)}`, folderPath })
          ),
        deleteFolderWorkspace,
        botsRoot: () => botsRoot,
        filesystem: localBotHomeFilesystem
      })
    )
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
    const groupsRuntime = stub<BotGroupRuntime>({
      store: groupStore,
      queues: new Map(),
      changed: noop,
      untrackHomeFolderId: noop,
      runtime: {
        bots: controller,
        deleteFolderWorkspace,
        botHomeDeps: {
          botsRoot: () => botsRoot,
          filesystem: localBotHomeFilesystem,
          getStore: () => ctrlStore
        }
      }
    })
    await deleteBotGroup(groupsRuntime, 'grp-1')
    expect(deletedWs).toContain(home.folderWorkspaceId)
    expect(existsSync(groupDir)).toBe(false)

    vi.spyOn(botChatSession, 'startBotSession').mockResolvedValue('sess-member-1')
    vi.spyOn(botMailChat, 'closeMemberChat').mockResolvedValue(undefined)
    let createdDir = ''
    vi.spyOn(controller, 'createGroupHome').mockImplementationOnce(async (name, agent) => {
      const allocated = await BotController.prototype.createGroupHome.call(controller, name, agent)
      createdDir = join(botsRoot, allocated.folder)
      return allocated
    })
    vi.spyOn(groupStore, 'put').mockImplementationOnce(() => {
      throw new Error('disk_full')
    })
    await expect(
      createBotGroup(groupsRuntime, { name: 'Rollback Room', botIds: ['bot-1'] })
    ).rejects.toThrow('disk_full')
    expect(createdDir && existsSync(createdDir)).toBe(false)
  })

  it('releases handed-over vs created botOwner stamps safely for local, remote, and legacy callers', () => {
    const own = (installationId: string, botId: string, how: 'created' | 'handed-over') =>
      ({ installationId, botId, how }) satisfies WorkspaceBotOwner
    const [deadC, deadH, remC, liveC] = [
      own('i-loc', 'b-dead', 'created'),
      own('i-loc', 'b-dead', 'handed-over'),
      own('i-rem', 'b-rem', 'created'),
      own('i-loc', 'b-live', 'created')
    ]
    const metas: Record<string, WorktreeMeta> = {
      'r::/c': stub<WorktreeMeta>({ instanceId: '1', hostId: 'local', botOwner: deadC }),
      'r::/h': stub<WorktreeMeta>({ instanceId: '2', hostId: 'local', botOwner: deadH }),
      'r::/r': stub<WorktreeMeta>({ instanceId: '3', hostId: 'local', botOwner: remC }),
      'r::/l': stub<WorktreeMeta>({ instanceId: '4', hostId: 'local', botOwner: liveC })
    }
    const f0 = stub<FolderWorkspace>({
      id: 'fh',
      projectGroupId: 'pg-1',
      name: 'H',
      folderPath: '/h',
      connectionId: null,
      botOwner: deadH
    })
    const store = stub<RuntimeStore>({
      getRepos: () => [{ id: 'r', path: '/r', connectionId: null }],
      getBots: () => [{ id: 'b-live', folderWorkspaceId: 'fw-live' }],
      getAllWorktreeMeta: () => metas,
      getWorktreeMeta: (id: string) => metas[id],
      setWorktreeMeta: (t: { id: string }, u: Partial<WorktreeMeta>) =>
        (metas[t.id] = { ...metas[t.id], ...u }),
      getFolderWorkspaces: () => [f0],
      getFolderWorkspace: (id: string) => (id === 'fh' ? f0 : undefined),
      updateFolderWorkspace: (_id: string, u: { botOwner?: WorkspaceBotOwner }) => {
        f0.botOwner = u.botOwner
        return f0
      }
    })
    const loc = { ownInstallationId: 'i-loc' }
    expect(releaseBotHomeOwners({ store, ...loc })).toEqual([])
    expect(releaseBotHomeOwners({ store, botId: 'b-dead', remote: true, ...loc })).toEqual([])
    expect(metas['r::/h'].botOwner).toEqual(deadH)

    releaseBotHomeOwners({ store, botId: 'b-dead', ...loc })
    expect([metas['r::/h'].botOwner, f0.botOwner]).toEqual([undefined, undefined])
    expect(metas['r::/l'].botOwner).toEqual(liveC)
    expect(metas['r::/c'].botOwner).toEqual({ ...deadC, released: true })

    expect(botOwnerOf(store, { workspaceId: 'r::/r' }, loc)).toEqual({ kind: 'bot', ...remC })
    releaseBotHomeOwners({
      store,
      homeInstallationId: 'i-rem',
      botId: 'b-rem',
      remote: true,
      ...loc
    })
    const releasedRem = { ...remC, released: true as const }
    expect(metas['r::/r'].botOwner).toEqual(releasedRem)
    expect(botOwnerOf(store, { workspaceId: 'r::/r' }, loc)).toBeNull()
    const match = createBotOwnerMatcher([
      { botId: 'b-rem', hostId: 'local', installationId: 'i-rem' }
    ])
    expect(match({ botOwner: metas['r::/r'].botOwner, hostId: 'local' })).toBeUndefined()
    const pg = stub<ProjectGroup>({ id: 'pg-1', name: 'D', parentPath: '/w', connectionId: null })
    expect(
      normalizeFolderWorkspaces([{ ...f0, botOwner: releasedRem }], [pg])[0]?.botOwner
    ).toEqual(releasedRem)
  })

  it('forgets salvage entries and prunes orchestration acts-for (via index) + settled read requests', async () => {
    const file = salvageStoreFile(mkTemp('orca-salvage-'))
    const salvage = new BotSalvageStore(salvageFileIo(() => file))
    await salvage.recordMoved('b-dead', '2026-12', ['- 2026-12-01 old'], 100)
    await salvage.recordMoved('b-live', '2026-12', ['- 2026-12-02 live'], 100)
    await salvage.forget('b-dead')
    expect(Object.keys((await salvage.get('b-dead')).sources)).toHaveLength(0)
    const reloaded = new BotSalvageStore(salvageFileIo(() => file))
    expect(Object.keys((await reloaded.get('b-live')).sources)).toHaveLength(1)

    const db = new OrchestrationDb(':memory:')
    disposables.push({ dispose: () => db.close() })
    const owner = { actsFor: [{ kind: 'owner' as const }] }
    const prefix = teammateTabListKey({ botId: 'b-dead', accountId: '' })
    db.recordBotConversationActsFor('s-dead', owner)
    db.recordBotConversationActsFor('s-mate', { ...owner, listHolder: `${prefix}a1` })
    db.recordBotConversationActsFor('s-live', owner)

    const admit = (id: string, toBotId: string, purpose: 'handoff' | 'question') =>
      db.admitBotRequest({
        rootKey: id,
        fromBotId: 'b-live',
        toBotId,
        purpose,
        depth: 1,
        record: '{}',
        message: { id, from: 'a', to: 'b', subject: id, body: id }
      })
    const taker = { kind: 'session' as const, sessionId: 's' }
    for (const id of ['m-settled', 'm-reply']) {
      admit(id, 'b-dead', 'handoff')
      db.markAsRead([id], taker)
      db.recordBotRequestOutcome(id, 'dropped')
    }
    db.insertMessage({ id: 'n', from: 'o', to: 'g', subject: 'd', body: 'd', threadId: 'm-reply' })
    admit('m-open', 'b-dead', 'question')
    admit('m-live', 'b-other', 'handoff')
    db.markAsRead(['m-live'], taker)
    db.recordBotRequestOutcome('m-live', 'answered')

    const hi = `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`
    const plan = db.db
      .prepare(
        'EXPLAIN QUERY PLAN DELETE FROM bot_conversation_acts_for WHERE list_holder >= ? AND list_holder < ?'
      )
      .all(prefix, hi)
      .map((r) => String(r.detail ?? ''))
    expect(plan.some((l) => l.includes('idx_bot_conversation_acts_for_list_holder'))).toBe(true)

    expect(
      db.deleteBotConversationActsFor({ sessionIds: ['s-dead'], listHolderPrefix: prefix })
    ).toBe(2)
    expect([
      db.getBotConversationActsFor('s-dead'),
      db.getBotConversationActsFor('s-mate')
    ]).toEqual([undefined, undefined])
    expect(db.getBotConversationActsFor('s-live')).toBeDefined()
    expect(db.pruneSettledBotRequests('b-dead')).toBe(1)
    expect([db.getBotRequest('m-settled'), db.getBotRequestOutcome('m-settled')]).toEqual([
      undefined,
      null
    ])
    expect(['m-reply', 'm-open', 'm-live'].every((id) => Boolean(db.getBotRequest(id)))).toBe(true)
  })
})
