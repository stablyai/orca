import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { makeRepo } from '../../../persistence/persistence-test-harness'
import {
  authorityProfile,
  B as CHAT,
  C as OPEN_CHAT,
  openAuthorityRuntime,
  physicalReload,
  root
} from '../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { WorkspaceChatRecords } from './workspace-chat-records'

it('gives no list of continuable chats while a saved one does not say where it belongs', async () => {
  const held = ['readable']
  const store = {
    listHeldSessionIds: () => held,
    conversationCount: () => 1,
    listConversations: () => [
      { sessionId: 'readable', location: { executionHostId: 'local', workspaceId: 'w' } }
    ]
  }
  const host = { hasSavedRecords: () => true, openRecords: async () => store }
  const records = new WorkspaceChatRecords(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing uses only these members.
    host as unknown as ConstructorParameters<typeof WorkspaceChatRecords>[0],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing resolves no location.
    {} as ConstructorParameters<typeof WorkspaceChatRecords>[1]
  )
  expect(await records.listContinuable()).toEqual([
    { sessionId: 'readable', workspaceId: 'w', name: null }
  ])
  held.push('unreadable')
  await expect(records.listContinuable()).rejects.toThrow('saved_chat_unreadable')
})

it('moves a chat from a folder workspace to a project, still starting in its own folder', async () => {
  const saved = await authorityProfile()
  const project = join(root, 'project')
  mkdirSync(project)
  saved.profile.addRepo(makeRepo({ id: 'project', path: project, kind: 'folder' }))
  const { runtime, store } = await openAuthorityRuntime(saved)
  const tabId = structuredAgentSessionTabId(CHAT)
  const toWorkspace = `project::${project}`

  await expect(
    runtime.parts.layout.applyLayoutCommand({
      type: 'moveTabToWorkspace',
      workspace: saved.workspace,
      toWorkspace,
      tabs: [{ tabId, newTabId: tabId, newEntityId: CHAT }]
    })
  ).resolves.toMatchObject({ ok: true })

  expect(store.getRecord(CHAT)).toMatchObject({
    launchDirectory: root,
    location: { workspaceId: toWorkspace, workspaceKind: 'git-worktree' }
  })
  const tabs = saved.profile.getWorkspaceSession('local').unifiedTabs ?? {}
  expect(tabs[saved.workspace] ?? []).toEqual([])
  expect(tabs[toWorkspace]).toMatchObject([{ entityId: CHAT }])
})

it('counts a closed chat as closed after a restart on a profile with no bots', async () => {
  const saved = await authorityProfile([], { records: [CHAT, OPEN_CHAT] })
  const first = await openAuthorityRuntime(saved)
  await first.store.showSessionTabs([CHAT, OPEN_CHAT])
  await first.store.setSessionTabVisibility(CHAT, false)

  const { store } = await physicalReload(first)

  expect(store.isSessionExplicitlyClosed(CHAT)).toBe(true)
  expect(store.isSessionExplicitlyClosed(OPEN_CHAT)).toBe(false)
})
