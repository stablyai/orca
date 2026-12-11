import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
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

it('refreshes only the configured project when removal makes an ambiguous ticket unique', async ({
  onTestFinished
}) => {
  const ticket = 'ticket-chat'
  const {
    runtime,
    profile: store,
    folderId
  } = await openAuthorityRuntime(
    await authorityProfile([ticket], {
      recordFields: { [ticket]: { conversationName: 'DEMO-42: Sample catalog' } }
    })
  )
  const project = makeRepo({ id: 'sample', kind: 'folder', path: join(root, 'project') })
  await mkdir(project.path)
  store.addRepo(project)
  const bot = makeTestBot({ id: 'ticket-bot', folderWorkspaceId: folderId })
  store.saveBot(bot)
  const home = join(root, 'bots', bot.folder)
  await mkdir(home, { recursive: true })
  await writeFile(
    join(home, 'jira-workspaces.json'),
    JSON.stringify({ repoId: project.id, jiraSiteUrl: 'https://jira.example' })
  )
  const first = '88888888-0000-4000-8000-000000000001'
  const second = '88888888-0000-4000-8000-000000000002'
  for (const instanceId of [first, second]) {
    const id = getRuntimeFolderWorkspaceInstanceId(project, instanceId)
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), {
      instanceId,
      linkedItems: [
        {
          provider: 'jira',
          type: 'issue',
          number: 0,
          identifier: 'DEMO-42',
          url: 'https://jira.example/browse/DEMO-42'
        }
      ]
    })
  }
  const readLinks = async () =>
    (await readSharedBotChatTreeParts(runtime, { botId: bot.id })).tree.workspaceLinks ?? []
  let visibleLinks = readLinks()
  expect(await visibleLinks).toEqual([])
  runtime.botJiraProjects.set('other-bot', 'other-project')
  const notices: (readonly string[])[] = []
  const stop = runtime.onClientEvent((event) => {
    if (event.type === 'botsChanged' && event.kinds?.includes('workers')) {
      notices.push(event.botIds ?? [])
      if (event.botIds?.includes(bot.id)) {
        visibleLinks = readLinks()
      }
    }
  })
  onTestFinished(stop)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await runtime.removeManagedWorktree(
      `id:${getRuntimeFolderWorkspaceInstanceId(project, first)}`,
      {
        hostId: 'local'
      }
    )
    await vi.advanceTimersByTimeAsync(0)
  } finally {
    vi.useRealTimers()
  }
  expect(notices).toEqual([['ticket-bot']])
  expect(await visibleLinks).toEqual([{ chatId: ticket, instanceId: second }])
})
