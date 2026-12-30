import { mkdir } from 'node:fs/promises'
import type { RuntimeClientEvent } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { createStore, makeRepo } from '../persistence/persistence-test-harness'
import {
  authorityProfile,
  openAuthorityRuntime,
  root
} from '../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { getRuntimeFolderWorkspaceInstanceId } from '../runtime/workspaces/catalog/runtime-folder-workspace'
import { saveChatWorkspaceLink } from './bot-chat-workspace-links'
import { watchLinkedBotWorkspaces } from './bot-chat-workspace-changes'
import { readSharedBotChatTreeParts } from './chat-tree/bot-chat-tree-host'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { resolveOrcaSessionParty } from '../runtime/orchestration/addressing/orchestration-party'
import { loadBotSubsystems } from '../runtime/construction/bot-subsystems-slot'
import { loadOrchestrationDbClass } from '../runtime/orchestration/db/orchestration-db-class'
import { BOT_RPC_METHODS } from '../runtime/rpc/methods/bot-rpc-methods'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'

it('invalidates linked instances once per removal batch and preserves same-locator links on another host', () => {
  const profile = createStore()
  const links = ['draft', 'appendix'].map((name) => ({
    chatId: 'notes',
    workspaceId: `sample::/${name}`,
    instanceId: `sample-${name}`
  }))
  const local = links.map((link) => hostWorktreeTarget({ id: link.workspaceId, hostId: 'local' }))
  const remote = hostWorktreeTarget({ id: links[0].workspaceId, hostId: 'ssh:sample' })
  const project = makeRepo({ id: 'sample', path: join(root, 'sample') })
  const unrelated = makeRepo({ id: 'separate', path: join(root, 'separate') })
  profile.addRepo(project)
  profile.addRepo(unrelated)
  profile.setWorktreeMetaBatch(
    local.map((target, i) => ({ target, meta: { instanceId: links[i].instanceId } }))
  )
  profile.setWorktreeMeta(remote, { instanceId: links[0].instanceId })
  const notices: string[][] = []
  const watch = watchLinkedBotWorkspaces(profile, (ids) => notices.push(ids))
  watch('writer', links)
  watch('archivist', [{ ...links[0], instanceId: 'earlier-draft' }])

  profile.updateRepo(unrelated, { externalWorktreeVisibility: 'show' })
  profile.updateRepo(project, { displayName: 'Sample project' })
  profile.parts.metadata.removeWorktreeMetaBatch([remote])
  expect(notices).toEqual([])
  expect(profile.peekWorktreeMetaForHost(local[0].id, 'local')?.instanceId).toBe('sample-draft')
  profile.parts.metadata.removeWorktreeMetaBatch(local)
  expect(notices).toEqual([['writer']])
})

it('projects only the assigned folder instance and keeps a later assignment when the old chat unlinks', async () => {
  await Promise.all([loadOrchestrationDbClass(), loadBotSubsystems()])
  const first = 'design-notes'
  const second = 'release-notes'
  const { runtime, profile, folderId, groupId } = await openAuthorityRuntime(
    await authorityProfile([first, second], {
      recordFields: {
        [first]: { conversationName: 'Notebook' },
        [second]: { conversationName: 'Notebook' }
      }
    })
  )
  const project = makeRepo({
    id: 'sample',
    kind: 'folder',
    path: join(root, 'sample'),
    externalWorktreeVisibilityLegacy: false,
    externalWorktreeVisibility: 'show'
  })
  await mkdir(project.path)
  profile.addRepo(project)
  const bot = makeTestBot({ folderWorkspaceId: folderId })
  profile.saveBot(bot)
  const instanceId = '88888888-0000-4000-8000-000000000001'
  const workspaceId = getRuntimeFolderWorkspaceInstanceId(project, instanceId)
  const target = hostWorktreeTarget({ id: workspaceId, hostId: 'local' })
  profile.setWorktreeMeta(target, { instanceId, taskFolderRoot: join(root, 'notes') })
  const method = BOT_RPC_METHODS.find((entry) => entry.name === 'bots.chats.linkWorkspace')!
  const db = runtime.parts.orchestration.getOrchestrationDb()
  db.botConversationActsFor.recordBotConversationActsFor(first, { actsFor: [{ kind: 'owner' }] })
  if (!isOrcaSessionId(first)) {
    throw new Error('Invalid fixture chat')
  }
  const caller = {
    ...resolveOrcaSessionParty(first, db),
    sessionId: first,
    workspaceId: `folder:${folderId}`,
    orcaSessionId: first
  }
  const change = (chatId: string, remove = false) =>
    method.handler(
      {
        callerSessionId: first,
        workspaceId,
        chatId,
        remove
      },
      { runtime, caller: { kind: 'local-cli' }, orchestrationCaller: caller }
    )
  const read = async () =>
    (await readSharedBotChatTreeParts(runtime, { botId: bot.id })).tree.workspaceLinks ?? []
  const list = BOT_RPC_METHODS.find((entry) => entry.name === 'bots.list')!
  const listedBot = async () =>
    (await list.handler(undefined, { runtime, caller: { kind: 'local-cli' } })).bots.find(
      (entry) => entry.id === bot.id
    )
  await change(first)
  expect(await read()).toEqual([{ chatId: first, workspaceId, instanceId }])
  expect(await listedBot()).toMatchObject({ hasChatWorkspaceLinks: true })
  await change(second)
  await change(first, true)
  expect(await read()).toEqual([{ chatId: second, workspaceId, instanceId }])
  await change(second, true)
  expect(await read()).toEqual([])
  expect(await listedBot()).toMatchObject({ hasChatWorkspaceLinks: false })
  db.botConversationActsFor.recordBotConversationActsFor(second, {
    actsFor: [
      { kind: 'person', source: 'orca', role: 'member', userId: 'sample-member', workspaceId: null }
    ]
  })
  await expect(change(second)).rejects.toThrow('open chat')
  const nextNotice = () =>
    new Promise<readonly string[] | undefined>((resolve) => {
      const stop = runtime.parts.events.clientEvents.on((event: RuntimeClientEvent) => {
        if (event.type === 'botsChanged' && event.kinds?.includes('workspaceLinks')) {
          stop()
          resolve(event.botIds)
        }
      })
    })
  const assigned = nextNotice()
  await change(first)
  await assigned
  await read()
  const other = makeTestBot({ id: 'editor', folder: 'editor', folderWorkspaceId: 'editor-home' })
  profile.saveBot(other)
  await saveChatWorkspaceLink(runtime, other.id, {
    chatId: 'editor-chat',
    workspaceId,
    instanceId: 'old-instance'
  })
  await readSharedBotChatTreeParts(runtime, { botId: other.id })
  const hidden = nextNotice()
  profile.updateRepo(project, { externalWorktreeVisibility: 'hide' })
  expect(await hidden).toEqual([bot.id])
  expect(await read()).toEqual([])
  const visible = nextNotice()
  profile.updateRepo(project, { externalWorktreeVisibility: 'show' })
  expect(await visible).toEqual([bot.id])
  expect(await read()).toEqual([{ chatId: first, workspaceId, instanceId }])
  const parent = profile.createFolderWorkspace({ projectGroupId: groupId, name: 'Research' })
  const nested = nextNotice()
  const childKey = worktreeWorkspaceKey(workspaceId)
  profile.setFolderParentLineage(target, {
    childWorkspaceKey: childKey,
    childInstanceId: instanceId,
    parentWorkspaceKey: folderWorkspaceKey(parent.id),
    parentInstanceId: parent.id,
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt: 1
  })
  expect(await read()).toEqual([])
  expect(await nested).toEqual([bot.id])
  const archived = nextNotice()
  profile.updateFolderWorkspace(parent.id, { isArchived: true })
  expect(await read()).toEqual([{ chatId: first, workspaceId, instanceId }])
  expect(await archived).toEqual([bot.id])
  const restored = nextNotice()
  profile.updateFolderWorkspace(parent.id, { isArchived: false })
  expect(await read()).toEqual([])
  expect(await restored).toEqual([bot.id])
  const released = nextNotice()
  profile.removeWorkspaceLineage((lineage) => lineage.childWorkspaceKey === childKey)
  expect(await released).toEqual([bot.id])
  expect(await read()).toEqual([{ chatId: first, workspaceId, instanceId }])
  const changed = nextNotice()
  await runtime.parts.workspaces.removeManagedWorktree(`id:${workspaceId}`, { hostId: 'local' })
  expect(await changed).toEqual([bot.id])
  expect(await read()).toEqual([])
})
