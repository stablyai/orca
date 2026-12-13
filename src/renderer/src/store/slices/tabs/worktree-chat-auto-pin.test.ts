import type * as RuntimeRpcCallModule from '../../../runtime/rpc/calls/runtime-rpc-call'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { DetectedWorktree } from '../../../../../shared/worktree/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import { drawTabsFromMain, type TabsDrawnFromMain } from './tabs-drawn-from-main.test-fixture'

const savedSettingsUpdates: Partial<GlobalSettings>[] = []

vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('../../testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

vi.stubGlobal('window', {
  api: {
    settings: {
      set: vi.fn(async (updates: Partial<GlobalSettings>) => {
        savedSettingsUpdates.push(updates)
        const current = store.getState().settings ?? getDefaultSettings('/tmp')
        return { ...current, ...updates }
      })
    },
    worktrees: { updateMeta: vi.fn() },
    ui: { set: vi.fn() },
    agentSession: { close: vi.fn().mockResolvedValue(undefined) }
  }
})

const { useAppStore: store } = await import('@/store/index')
const { installWorktreeChatAutoPin } = await import('@/app-shell/worktree-chat-auto-pin')
const { dispatchWorkspaceTabCommand } = await import('@/lib/workspace/tabs/workspace-tab-commands')
const { openStructuredAgentSessionProvisionalTab } =
  await import('@/lib/agent-session/launch/structured-agent-session-launch-surface')

const GIT_REPO_ID = 'repo-git'
const FOLDER_REPO_ID = 'repo-folder'
const ORCA_WT_ID = `${GIT_REPO_ID}::/workspaces/feature-a`
const MAIN_WT_ID = `${GIT_REPO_ID}::/repos/main`
const EXTERNAL_WT_ID = `${GIT_REPO_ID}::/external/branch-b`
const SCRATCH_WT_ID = `${GIT_REPO_ID}::/repos/main/.claude/worktrees/scratch`
const FOLDER_REPO_WT_ID = `${FOLDER_REPO_ID}::/folders/notes`
const FOLDER_WS_ID = 'folder:standalone-1'

const GIT_REPO: Repo = {
  id: GIT_REPO_ID,
  path: '/repos/main',
  displayName: 'main',
  badgeColor: '#000',
  addedAt: 0
}

const FOLDER_REPO: Repo = {
  id: FOLDER_REPO_ID,
  path: '/folders/notes',
  displayName: 'notes',
  kind: 'folder',
  badgeColor: '#000',
  addedAt: 0
}

function detected(
  overrides: Partial<DetectedWorktree> & Pick<DetectedWorktree, 'id' | 'repoId' | 'path'>
): DetectedWorktree {
  return {
    ...makeWorktree(overrides),
    ownership: overrides.ownership ?? 'orca-managed',
    selectedCheckout: overrides.selectedCheckout ?? false,
    visible: overrides.visible ?? true
  }
}

function seedWorkspaces(settingsOverrides: Partial<GlobalSettings> = {}): void {
  savedSettingsUpdates.length = 0
  store.setState(store.getInitialState(), true)

  const orcaWorktree = detected({
    id: ORCA_WT_ID,
    repoId: GIT_REPO_ID,
    path: '/workspaces/feature-a',
    isMainWorktree: false,
    createdAt: 1000,
    ownership: 'orca-managed'
  })
  const mainWorktree = detected({
    id: MAIN_WT_ID,
    repoId: GIT_REPO_ID,
    path: '/repos/main',
    isMainWorktree: true,
    selectedCheckout: true,
    ownership: 'orca-managed'
  })
  const externalWorktree = detected({
    id: EXTERNAL_WT_ID,
    repoId: GIT_REPO_ID,
    path: '/external/branch-b',
    isMainWorktree: false,
    ownership: 'external'
  })
  const scratchWorktree = detected({
    id: SCRATCH_WT_ID,
    repoId: GIT_REPO_ID,
    path: '/repos/main/.claude/worktrees/scratch',
    isMainWorktree: false,
    ownership: 'agent-scratch'
  })
  const folderRepoWorktree = detected({
    id: FOLDER_REPO_WT_ID,
    repoId: FOLDER_REPO_ID,
    path: '/folders/notes',
    isMainWorktree: false,
    createdAt: 1000,
    ownership: 'orca-managed'
  })

  store.setState({
    workspaceSessionReady: true,
    settings: {
      ...getDefaultSettings('/tmp'),
      ...settingsOverrides
    },
    repos: [GIT_REPO, FOLDER_REPO],
    worktreesByRepo: {
      [GIT_REPO_ID]: [orcaWorktree, mainWorktree, externalWorktree, scratchWorktree],
      [FOLDER_REPO_ID]: [folderRepoWorktree]
    },
    detectedWorktreesByRepo: {
      [GIT_REPO_ID]: {
        repoId: GIT_REPO_ID,
        authoritative: true,
        source: 'git',
        worktrees: [orcaWorktree, mainWorktree, externalWorktree, scratchWorktree]
      },
      [FOLDER_REPO_ID]: {
        repoId: FOLDER_REPO_ID,
        authoritative: true,
        source: 'git',
        worktrees: [folderRepoWorktree]
      }
    }
  })
}

function findChatTabBySession(worktreeId: string, sessionId: string) {
  return (store.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
    (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
  )
}

function isTabPinned(worktreeId: string, tabId: string): boolean {
  return (
    (store.getState().unifiedTabsByWorktree[worktreeId] ?? []).find((tab) => tab.id === tabId)
      ?.isPinned === true
  )
}

function hasTab(worktreeId: string, tabId: string): boolean {
  return (store.getState().unifiedTabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)
}

let disposeAutoPin: (() => void) | undefined
let main: TabsDrawnFromMain | undefined

afterEach(() => {
  disposeAutoPin?.()
  disposeAutoPin = undefined
  main?.close()
  main = undefined
})

describe('worktree chat auto-pin', () => {
  it('auto-pins existing and newly created chat tabs only in Orca-created git worktrees', async () => {
    seedWorkspaces({ autoPinWorktreeChatTabs: false })
    const existingOrcaChat = store.getState().createUnifiedTab(ORCA_WT_ID, 'agent-session', {
      entityId: 'session-existing',
      label: 'Existing chat'
    })
    const orcaTerminal = store.getState().createUnifiedTab(ORCA_WT_ID, 'terminal', {
      entityId: 'term-1',
      label: 'Terminal 1'
    })
    const mainChat = store.getState().createUnifiedTab(MAIN_WT_ID, 'agent-session', {
      entityId: 'session-main',
      label: 'Main repo chat'
    })
    const externalChat = store.getState().createUnifiedTab(EXTERNAL_WT_ID, 'agent-session', {
      entityId: 'session-external',
      label: 'External worktree chat'
    })
    const scratchChat = store.getState().createUnifiedTab(SCRATCH_WT_ID, 'agent-session', {
      entityId: 'session-scratch',
      label: 'Scratch chat'
    })
    const folderRepoChat = store.getState().createUnifiedTab(FOLDER_REPO_WT_ID, 'agent-session', {
      entityId: 'session-folder-repo',
      label: 'Folder repo chat'
    })
    const folderWsChat = store.getState().createUnifiedTab(FOLDER_WS_ID, 'agent-session', {
      entityId: 'session-folder-ws',
      label: 'Folder workspace chat'
    })
    const floatingChat = store
      .getState()
      .createUnifiedTab(FLOATING_TERMINAL_WORKTREE_ID, 'agent-session', {
        entityId: 'session-floating',
        label: 'Floating chat'
      })

    main = await drawTabsFromMain(store)
    disposeAutoPin = installWorktreeChatAutoPin(store)
    await main.settle()

    // Default off: nothing is pinned.
    expect(isTabPinned(ORCA_WT_ID, existingOrcaChat.id)).toBe(false)

    // Turning the setting on pins only the Orca git worktree chat tab.
    store.setState((state) => ({
      settings: { ...state.settings!, autoPinWorktreeChatTabs: true }
    }))
    await main.settle()

    expect(isTabPinned(ORCA_WT_ID, existingOrcaChat.id)).toBe(true)
    expect(isTabPinned(ORCA_WT_ID, orcaTerminal.id)).toBe(false)
    expect(isTabPinned(MAIN_WT_ID, mainChat.id)).toBe(false)
    expect(isTabPinned(EXTERNAL_WT_ID, externalChat.id)).toBe(false)
    expect(isTabPinned(SCRATCH_WT_ID, scratchChat.id)).toBe(false)
    expect(isTabPinned(FOLDER_REPO_WT_ID, folderRepoChat.id)).toBe(false)
    expect(isTabPinned(FOLDER_WS_ID, folderWsChat.id)).toBe(false)
    expect(isTabPinned(FLOATING_TERMINAL_WORKTREE_ID, floatingChat.id)).toBe(false)

    // Newly opened chat tab through main-owned layout is also auto-pinned immediately.
    openStructuredAgentSessionProvisionalTab({
      worktreeId: ORCA_WT_ID,
      executionHostId: 'local',
      sessionId: 'session-launched',
      agent: 'claude'
    })
    await main.settle()
    const launchedChat = findChatTabBySession(ORCA_WT_ID, 'session-launched')
    expect(launchedChat?.isPinned).toBe(true)
  })

  it('remembers a manual unpin across restarts and clears the opt-out if manually re-pinned', async () => {
    seedWorkspaces({ autoPinWorktreeChatTabs: true })
    main = await drawTabsFromMain(store)
    disposeAutoPin = installWorktreeChatAutoPin(store)

    openStructuredAgentSessionProvisionalTab({
      worktreeId: ORCA_WT_ID,
      executionHostId: 'local',
      sessionId: 'session-unpinned',
      agent: 'claude'
    })
    await main.settle()
    const chat = findChatTabBySession(ORCA_WT_ID, 'session-unpinned')!
    expect(chat.isPinned).toBe(true)

    // Manual unpin opts this chat out and persists the choice.
    store.getState().unpinTab(chat.id)
    await main.settle()
    expect(isTabPinned(ORCA_WT_ID, chat.id)).toBe(false)
    expect(store.getState().settings?.autoPinWorktreeChatUnpinnedSessionIds).toEqual([
      'session-unpinned'
    ])
    expect(savedSettingsUpdates).toContainEqual({
      autoPinWorktreeChatUnpinnedSessionIds: ['session-unpinned']
    })

    // Simulate restarting Orca with the persisted settings and hydrated unpinned tab.
    const persistedOptOut = store.getState().settings?.autoPinWorktreeChatUnpinnedSessionIds
    disposeAutoPin()
    main.close()
    seedWorkspaces({
      autoPinWorktreeChatTabs: true,
      autoPinWorktreeChatUnpinnedSessionIds: persistedOptOut
    })
    const restoredChat = store.getState().createUnifiedTab(ORCA_WT_ID, 'agent-session', {
      id: chat.id,
      entityId: 'session-unpinned',
      label: 'Worker chat'
    })
    const freshChat = store.getState().createUnifiedTab(ORCA_WT_ID, 'agent-session', {
      entityId: 'session-fresh',
      label: 'Fresh chat'
    })
    main = await drawTabsFromMain(store)
    disposeAutoPin = installWorktreeChatAutoPin(store)
    await main.settle()

    expect(isTabPinned(ORCA_WT_ID, restoredChat.id)).toBe(false)
    expect(isTabPinned(ORCA_WT_ID, freshChat.id)).toBe(true)

    // Manually re-pinning removes the session from the opt-out list.
    store.getState().pinTab(restoredChat.id)
    await main.settle()
    expect(isTabPinned(ORCA_WT_ID, restoredChat.id)).toBe(true)
    expect(store.getState().settings?.autoPinWorktreeChatUnpinnedSessionIds).toEqual([])
  })

  it('requires close confirmation without dont-ask-again even when confirmClosePinnedTab is off, and stops once unpinned or disabled', async () => {
    seedWorkspaces({
      autoPinWorktreeChatTabs: true,
      confirmClosePinnedTab: false,
      skipCloseTerminalWithRunningProcessConfirm: true
    })
    const chat = store.getState().createUnifiedTab(ORCA_WT_ID, 'agent-session', {
      entityId: 'session-protected',
      label: 'Protected chat'
    })
    const mainChat = store.getState().createUnifiedTab(MAIN_WT_ID, 'agent-session', {
      entityId: 'session-main-pinned',
      label: 'Main pinned chat',
      isPinned: true
    })
    main = await drawTabsFromMain(store)
    disposeAutoPin = installWorktreeChatAutoPin(store)
    await main.settle()
    expect(isTabPinned(ORCA_WT_ID, chat.id)).toBe(true)

    // Bulk and split-group closes skip the pinned worktree chat without prompting.
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: ORCA_WT_ID, tabId: chat.id },
      bulk: true
    })
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: ORCA_WT_ID, tabId: chat.id },
      skipEmptyCheck: true
    })
    await main.settle()
    expect(hasTab(ORCA_WT_ID, chat.id)).toBe(true)
    expect(store.getState().pinnedTabCloseConfirm).toBeNull()

    // Single close ignores confirmClosePinnedTab: false and hides "Don't ask again".
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: ORCA_WT_ID, tabId: chat.id }
    })
    expect(store.getState().pinnedTabCloseConfirm?.hideDontAskAgain).toBe(true)
    expect(hasTab(ORCA_WT_ID, chat.id)).toBe(true)
    store.getState().dismissPinnedTabClose()
    await main.settle()
    expect(hasTab(ORCA_WT_ID, chat.id)).toBe(true)

    // A manually pinned main-repo chat still honors confirmClosePinnedTab: false.
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: MAIN_WT_ID, tabId: mainChat.id }
    })
    await main.settle()
    expect(store.getState().pinnedTabCloseConfirm).toBeNull()
    expect(hasTab(MAIN_WT_ID, mainChat.id)).toBe(false)

    // Turning off autoPinWorktreeChatTabs lifts the mandatory prompt immediately.
    store.setState((state) => ({
      settings: { ...state.settings!, autoPinWorktreeChatTabs: false }
    }))
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: ORCA_WT_ID, tabId: chat.id }
    })
    await main.settle()
    expect(store.getState().pinnedTabCloseConfirm).toBeNull()
    expect(hasTab(ORCA_WT_ID, chat.id)).toBe(false)

    // Re-enabling and manually unpinning also lets the tab close without prompting.
    store.setState((state) => ({
      settings: { ...state.settings!, autoPinWorktreeChatTabs: true }
    }))
    openStructuredAgentSessionProvisionalTab({
      worktreeId: ORCA_WT_ID,
      executionHostId: 'local',
      sessionId: 'session-second',
      agent: 'claude'
    })
    await main.settle()
    const secondChat = findChatTabBySession(ORCA_WT_ID, 'session-second')!
    expect(secondChat.isPinned).toBe(true)
    store.getState().unpinTab(secondChat.id)
    await main.settle()
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: ORCA_WT_ID, tabId: secondChat.id }
    })
    await main.settle()
    expect(store.getState().pinnedTabCloseConfirm).toBeNull()
    expect(hasTab(ORCA_WT_ID, secondChat.id)).toBe(false)
  })
})
