// Main-owned session.tabs.setTabProps across terminal, editor, browser (workspace/page ids) and agent-session tabs.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import {
  LEAF_A,
  PTY_A,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../terminal/layout/main-owned-workspace-runtime-fixture'

const WORKTREE_SELECTOR = `id:${WORKTREE_ID}`

function layoutTab(
  fixture: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>,
  tabId: string,
  worktreeId = WORKTREE_ID
) {
  return loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    fixture.session(),
    nameBasedLoadContext()
  ).layout.workspaces[worktreeId]?.tabs.find((tab) => tab.id === tabId)
}

async function attachAuthoritativeWindow(
  fixture: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>
) {
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: (windowId: number) => windowId === 1,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  fixture.runtime.attachWindow(1)
  await fixture.runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
}

function installStubChatHost(
  setUserConversationName: (
    sessionId: string,
    name: string,
    write: string
  ) => Promise<{ applied: boolean }>
): void {
  const stub = { getSessionTabId: () => undefined, setUserConversationName }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setTabProps and snapshot reconciliation read only getSessionTabId and setUserConversationName on the structured session host.
  setStructuredAgentSessionHost(stub as never)
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  setRuntimeDesktopSurface(null)
})

describe('main-owned session.tabs.setTabProps', () => {
  it('applies color and pin to browser tabs addressed by browserWorkspaceId or browserPageId !== tab.id', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    await attachAuthoritativeWindow(fixture)
    const opened = await fixture.runtime.applyLayoutCommand({
      type: 'openBrowserTab',
      workspace: WORKTREE_ID,
      tabId: 'tab-browser',
      browserTabId: 'browser-ws-1',
      pageId: 'browser-page-1',
      clientHost: { browserHostClientId: 'desktop-2', desktopOnly: true, savedAt: 1 }
    })
    expect(opened.ok).toBe(true)

    await fixture.runtime.setMobileSessionTabProps(WORKTREE_SELECTOR, {
      tabId: 'browser-ws-1',
      color: '#ef4444',
      isPinned: true
    })
    expect(layoutTab(fixture, 'tab-browser')).toMatchObject({
      color: '#ef4444',
      isPinned: true
    })

    await fixture.runtime.setMobileSessionTabProps(WORKTREE_SELECTOR, {
      tabId: 'browser-page-1',
      color: '#22c55e',
      isPinned: false
    })
    expect(layoutTab(fixture, 'tab-browser')).toMatchObject({
      color: '#22c55e',
      isPinned: false
    })
  })

  it('applies props and rename to a terminal tab addressed by its row id <tabId>::<leafId>', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    await attachAuthoritativeWindow(fixture)

    await fixture.runtime.setMobileSessionTabProps(WORKTREE_SELECTOR, {
      tabId: `${TAB_ID}::${LEAF_A}`,
      color: '#3b82f6',
      isPinned: true,
      viewMode: 'chat',
      customTitle: 'Build'
    })
    expect(layoutTab(fixture, TAB_ID)).toMatchObject({
      color: '#3b82f6',
      isPinned: true,
      viewMode: 'chat',
      customTitle: 'Build'
    })
    expect(fixture.ptyRecord(PTY_A)?.title).toBe('Build')

    await expect(
      fixture.runtime.setMobileSessionTabProps(WORKTREE_SELECTOR, {
        tabId: `${TAB_ID}::00000000-0000-4000-8000-000000000000`,
        color: '#000000'
      })
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(layoutTab(fixture, TAB_ID)?.color).toBe('#3b82f6')
  })

  it('applies props and combined rename on agent-session chat tabs addressed by agent-session:<sessionId>', async () => {
    const fixture = await setupMainOwnedWorkspace()
    await attachAuthoritativeWindow(fixture)
    const opened = await fixture.runtime.applyLayoutCommand({
      type: 'openAgentSessionTab',
      workspace: WORKTREE_ID,
      tabId: 'slot-chat-1',
      sessionId: 'sess-1',
      agent: 'claude'
    })
    expect(opened.ok).toBe(true)

    const renames: [string, string, string][] = []
    installStubChatHost(async (sessionId, name, write) => {
      renames.push([sessionId, name, write])
      return { applied: true }
    })
    vi.spyOn(fixture.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)

    await fixture.runtime.setMobileSessionTabProps(WORKTREE_SELECTOR, {
      tabId: 'agent-session:sess-1',
      color: '#a855f7',
      isPinned: true
    })
    expect(layoutTab(fixture, 'slot-chat-1')).toMatchObject({
      color: '#a855f7',
      isPinned: true
    })

    await fixture.runtime.setMobileSessionTabProps(WORKTREE_SELECTOR, {
      tabId: 'agent-session:sess-1',
      color: '#f97316',
      isPinned: false,
      customTitle: 'Release Notes'
    })
    expect(layoutTab(fixture, 'slot-chat-1')).toMatchObject({
      color: '#f97316',
      isPinned: false
    })
    expect(renames).toEqual([['sess-1', 'Release Notes', 'rename']])
  })

  it('refuses viewMode on non-terminal tabs with invalid_params without mutating anything', async () => {
    const fixture = await setupMainOwnedWorkspace()
    await attachAuthoritativeWindow(fixture)
    await fixture.runtime.applyLayoutCommand({
      type: 'openEditorTab',
      workspace: WORKTREE_ID,
      tabId: 'tab-editor',
      fileId: '/workspace/README.md',
      contentType: 'editor',
      file: { filePath: '/workspace/README.md', relativePath: 'README.md', language: 'markdown' }
    })
    await fixture.runtime.applyLayoutCommand({
      type: 'openBrowserTab',
      workspace: WORKTREE_ID,
      tabId: 'tab-browser',
      browserTabId: 'browser-ws-1',
      pageId: 'browser-page-1'
    })
    await fixture.runtime.applyLayoutCommand({
      type: 'openAgentSessionTab',
      workspace: WORKTREE_ID,
      tabId: 'slot-chat-1',
      sessionId: 'sess-1',
      agent: 'claude'
    })

    const setUserConversationName = vi.fn(async () => ({ applied: true }))
    installStubChatHost(setUserConversationName)
    vi.spyOn(fixture.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)

    for (const tabId of ['tab-editor', 'browser-ws-1', 'agent-session:sess-1']) {
      await expect(
        fixture.runtime.setMobileSessionTabProps(WORKTREE_SELECTOR, {
          tabId,
          color: '#ef4444',
          viewMode: 'chat',
          customTitle: 'Should Not Apply'
        })
      ).rejects.toThrow('invalid_params')
    }
    expect(layoutTab(fixture, 'tab-editor')?.color).toBeNull()
    expect(layoutTab(fixture, 'tab-browser')?.color).toBeNull()
    expect(layoutTab(fixture, 'slot-chat-1')?.color).toBeNull()
    expect(setUserConversationName).not.toHaveBeenCalled()
  })

  it('enforces botHomePinRefusal on the resolved layout tab even when addressed by internal slot id', async () => {
    const fixture = await setupMainOwnedWorkspace()
    await attachAuthoritativeWindow(fixture)
    const botFolderId = 'fw-bot-1'
    const botWorkspaceId = folderWorkspaceKey(botFolderId)
    const botSelector = `id:${botWorkspaceId}`
    const botFolder = {
      id: botFolderId,
      path: '/workspace/bot',
      name: 'Bot',
      badgeColor: 'blue',
      addedAt: 1
    }
    Object.assign(fixture.runtime.requireStore(), {
      getSettings: () => ({ botsEnabled: true }),
      getFolderWorkspace: (id: string) => (id === botFolderId ? botFolder : undefined),
      getFolderWorkspaces: () => [botFolder],
      getBots: () => [{ folderWorkspaceId: botFolderId, chatSessionId: 'sess-home' }]
    })
    await fixture.runtime.applyLayoutCommand({
      type: 'openAgentSessionTab',
      workspace: botWorkspaceId,
      tabId: 'slot-home',
      sessionId: 'sess-home',
      agent: 'claude'
    })
    await fixture.runtime.applyLayoutCommand({
      type: 'setTabProps',
      workspace: botWorkspaceId,
      tabId: 'slot-home',
      isPinned: true
    })
    await fixture.runtime.applyLayoutCommand({
      type: 'openAgentSessionTab',
      workspace: botWorkspaceId,
      tabId: 'slot-side',
      sessionId: 'sess-side',
      agent: 'claude'
    })

    const setUserConversationName = vi.fn(async () => ({ applied: true }))
    installStubChatHost(setUserConversationName)
    vi.spyOn(fixture.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)

    await expect(
      fixture.runtime.setMobileSessionTabProps(botSelector, {
        tabId: 'slot-home',
        isPinned: false,
        customTitle: 'Should Not Rename'
      })
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: "A bot's Home chat stays pinned"
    })
    expect(layoutTab(fixture, 'slot-home', botWorkspaceId)?.isPinned).toBe(true)
    expect(setUserConversationName).not.toHaveBeenCalled()

    await expect(
      fixture.runtime.setMobileSessionTabProps(botSelector, {
        tabId: 'slot-side',
        isPinned: true
      })
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: "A bot's side chats can't be pinned"
    })
    expect(layoutTab(fixture, 'slot-side', botWorkspaceId)?.isPinned).not.toBe(true)

    await fixture.runtime.setMobileSessionTabProps(botSelector, {
      tabId: 'slot-home',
      color: '#ef4444'
    })
    expect(layoutTab(fixture, 'slot-home', botWorkspaceId)).toMatchObject({
      color: '#ef4444',
      isPinned: true
    })
  })

  it('saves the pane or chat an automation run started on its tab', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const chat = await fixture.runtime.applyLayoutCommand({
      type: 'openAgentSessionTab',
      workspace: WORKTREE_ID,
      tabId: 'tab-chat',
      sessionId: 'chat-1',
      agent: 'claude'
    })
    expect(chat.ok).toBe(true)
    await fixture.runtime.mainLayoutRenames.markAutomationRunTab({
      workspaceId: WORKTREE_ID,
      terminalPaneKey: `${TAB_ID}:${LEAF_A}`
    })
    await fixture.runtime.mainLayoutRenames.markAutomationRunTab({
      workspaceId: WORKTREE_ID,
      chatSessionId: 'chat-1'
    })
    expect(layoutTab(fixture, TAB_ID)?.automationRunPane).toBe(LEAF_A)
    expect(layoutTab(fixture, 'tab-chat')?.automationRunPane).toBe('chat-1')
  })
})
