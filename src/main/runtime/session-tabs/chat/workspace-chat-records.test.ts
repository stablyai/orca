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

it('keeps a closed chat out of a new tab list built from a pre-close layout', async () => {
  const saved = await authorityProfile([CHAT], { records: [CHAT, OPEN_CHAT], visible: [CHAT] })
  const { runtime, store, workspace } = await openAuthorityRuntime(saved)
  const { chats, tabs, tabClose } = runtime.parts
  await chats.restoreStructuredAgentSessionTabs()
  const closedTab = tabs.mobileSessionTabsByWorktree.get(workspace)?.tabs[0]
  if (!closedTab) {
    throw new Error('Missing initial chat tab')
  }
  await tabClose.closeMobileSessionTab(`id:${workspace}`, 'agent-session:chat-b-0002', {
    person: 'owner',
    reason: 'user'
  })
  expect(store.isSessionTabRetired(CHAT)).toBe(true)
  expect(tabs.mobileSessionTabsByWorktree.get(workspace)?.tabs).toEqual([])
  await chats.publishStructuredAgentSessionTab({
    person: 'owner',
    workspaceId: workspace,
    sessionId: OPEN_CHAT,
    agent: 'codex',
    activate: true
  })
  const opened = tabs.mobileSessionTabsByWorktree.get(workspace)
  if (!opened) {
    throw new Error('Missing new tab list')
  }
  // The layout that placed the new tab still carried the old tab and its group order.
  const after = tabs.storeMobileSessionSnapshot(workspace, {
    ...opened,
    snapshotVersion: opened.snapshotVersion + 1,
    tabs: [closedTab, ...opened.tabs],
    tabGroups: opened.tabGroups?.map((group) => ({
      ...group,
      tabOrder: [closedTab.id, ...group.tabOrder]
    }))
  })
  expect(after.tabs.map((tab) => tab.id)).toEqual(['agent-session:chat-c-0003'])
  expect(after.tabGroups?.flatMap((group) => group.tabOrder)).toEqual(['agent-session:chat-c-0003'])
  expect(after.activeTabId).toBe('agent-session:chat-c-0003')

  await chats.publishStructuredAgentSessionTab({
    person: 'owner',
    workspaceId: workspace,
    sessionId: CHAT,
    agent: 'codex',
    activate: true,
    navigation: 'caller'
  })
  const reopened = tabs.mobileSessionTabsByWorktree.get(workspace)
  expect(reopened?.tabs).toHaveLength(2)
  expect(reopened?.tabs.find((tab) => tab.id === reopened.activeTabId)).toMatchObject({
    sessionId: 'chat-b-0002'
  })
})
