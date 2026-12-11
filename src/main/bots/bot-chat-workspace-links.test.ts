import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { makeRepo } from '../persistence/persistence-test-harness'
import {
  authorityProfile,
  openAuthorityRuntime,
  root
} from '../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { getRuntimeFolderWorkspaceInstanceId } from '../runtime/workspaces/catalog/runtime-folder-workspace'
import { readSharedBotChatTreeParts } from './bot-chat-tree-host'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { resolveOrcaSessionParty } from '../runtime/orchestration/addressing/orchestration-party'
import { BOT_CHATS_METHODS } from '../runtime/rpc/methods/bots-chats'

it('projects only the assigned folder instance and keeps a later assignment when the old chat unlinks', async () => {
  const first = 'design-notes'
  const second = 'release-notes'
  const { runtime, profile, folderId } = await openAuthorityRuntime(
    await authorityProfile([first, second], {
      recordFields: {
        [first]: { conversationName: 'Notebook' },
        [second]: { conversationName: 'Notebook' }
      }
    })
  )
  const project = makeRepo({ id: 'sample', kind: 'folder', path: join(root, 'sample') })
  await mkdir(project.path)
  profile.addRepo(project)
  const bot = makeTestBot({ folderWorkspaceId: folderId })
  profile.saveBot(bot)
  const instanceId = '88888888-0000-4000-8000-000000000001'
  const workspaceId = getRuntimeFolderWorkspaceInstanceId(project, instanceId)
  const target = hostWorktreeTarget({ id: workspaceId, hostId: 'local' })
  profile.setWorktreeMeta(target, { instanceId })
  const method = BOT_CHATS_METHODS.find((entry) => entry.name === 'bots.chats.linkWorkspace')!
  const db = runtime.getOrchestrationDb()
  db.recordBotConversationActsFor(first, { actsFor: [{ kind: 'owner' }] })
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
  await change(first)
  expect(await read()).toEqual([{ chatId: first, workspaceId, instanceId }])
  await change(second)
  await change(first, true)
  expect(await read()).toEqual([{ chatId: second, workspaceId, instanceId }])
  await change(second, true)
  expect(await read()).toEqual([])
  db.recordBotConversationActsFor(second, {
    actsFor: [
      { kind: 'person', source: 'orca', role: 'member', userId: 'sample-member', workspaceId: null }
    ]
  })
  await expect(change(second)).rejects.toThrow('open chat')
  const nextNotice = () =>
    new Promise<readonly string[] | undefined>((resolve) => {
      const stop = runtime.onClientEvent((event) => {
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
  const changed = nextNotice()
  await runtime.removeManagedWorktree(`id:${workspaceId}`, { hostId: 'local' })
  expect(await changed).toEqual([bot.id])
  expect(await read()).toEqual([])
})
