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
const { isOrcaCreatedGitWorktree } =
  await import('@/store/slices/tabs/worktree-chat-auto-pin-policy')
const { mergeDetectedWorktreesForHost } =
  await import('@/store/slices/worktrees/listing/detected-worktree-host-merge')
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

  it('ignores another host sole detected row when a newly created local worktree is not in detectedWorktreesByRepo yet', async () => {
    const TWIN_REPO_ID = 'repo-twin'
    const TWIN_WT_ID = `${TWIN_REPO_ID}::/workspaces/shared-name`
    const sshExternalDetected = detected({
      id: TWIN_WT_ID,
      repoId: TWIN_REPO_ID,
      path: '/workspaces/shared-name',
      hostId: 'ssh:box',
      isMainWorktree: false,
      ownership: 'external'
    })
    const localCreatedWorktree = makeWorktree({
      id: TWIN_WT_ID,
      repoId: TWIN_REPO_ID,
      path: '/workspaces/shared-name',
      hostId: 'local',
      isMainWorktree: false,
      createdAt: 2000
    })

    savedSettingsUpdates.length = 0
    store.setState(store.getInitialState(), true)
    store.setState({
      workspaceSessionReady: true,
      settings: {
        ...getDefaultSettings('/tmp'),
        autoPinWorktreeChatTabs: true,
        confirmClosePinnedTab: false,
        skipCloseTerminalWithRunningProcessConfirm: true
      },
      repos: [
        { ...GIT_REPO, id: TWIN_REPO_ID, executionHostId: 'local' },
        { ...GIT_REPO, id: TWIN_REPO_ID, connectionId: 'box', executionHostId: 'ssh:box' }
      ],
      worktreesByRepo: {
        [TWIN_REPO_ID]: [localCreatedWorktree, sshExternalDetected]
      },
      detectedWorktreesByRepo: {
        [TWIN_REPO_ID]: {
          repoId: TWIN_REPO_ID,
          authoritative: true,
          source: 'git',
          // Only the SSH host's external detected row has arrived so far.
          worktrees: [sshExternalDetected]
        }
      }
    })

    const localChat = store.getState().createUnifiedTab(TWIN_WT_ID, 'agent-session', {
      entityId: 'session-local-new',
      executionHostId: 'local',
      label: 'Local new worktree chat'
    })
    main = await drawTabsFromMain(store)
    // Add the SSH sibling chat after local main hydrates so it retains its ssh:box executionHostId.
    const sshExternalChat = store.getState().createUnifiedTab(TWIN_WT_ID, 'agent-session', {
      entityId: 'session-ssh-external',
      executionHostId: 'ssh:box',
      label: 'SSH external chat'
    })
    disposeAutoPin = installWorktreeChatAutoPin(store)
    await main.settle()

    expect(isOrcaCreatedGitWorktree(store.getState(), TWIN_WT_ID, 'local')).toBe(true)
    expect(isOrcaCreatedGitWorktree(store.getState(), TWIN_WT_ID, 'ssh:box')).toBe(false)
    expect(isTabPinned(TWIN_WT_ID, localChat.id)).toBe(true)
    expect(isTabPinned(TWIN_WT_ID, sshExternalChat.id)).toBe(false)
  })

  it('checks creation provenance on session-fallback hosts without weakening authoritative detectedList rows', async () => {
    const LEGACY_REPO_ID = 'repo-legacy'
    const LEGACY_ORCA_WT_ID = `${LEGACY_REPO_ID}::/workspaces/legacy-orca`
    const LEGACY_EXTERNAL_WT_ID = `${LEGACY_REPO_ID}::/external/legacy-ext`
    const GIT_DETECTED_ORCA_WT_ID = `${GIT_REPO_ID}::/workspaces/detected-orca-no-ts`

    // Legacy worktree.list fallback stamps every row as ownership: 'orca-managed'.
    const legacyOrca = detected({
      id: LEGACY_ORCA_WT_ID,
      repoId: LEGACY_REPO_ID,
      path: '/workspaces/legacy-orca',
      isMainWorktree: false,
      createdAt: 1500,
      ownership: 'orca-managed'
    })
    const legacyExternal = detected({
      id: LEGACY_EXTERNAL_WT_ID,
      repoId: LEGACY_REPO_ID,
      path: '/external/legacy-ext',
      isMainWorktree: false,
      ownership: 'orca-managed'
    })
    // Authoritative git scan row classified as orca-managed without createdAt on the Worktree payload.
    const authoritativeOrca = detected({
      id: GIT_DETECTED_ORCA_WT_ID,
      repoId: GIT_REPO_ID,
      path: '/workspaces/detected-orca-no-ts',
      isMainWorktree: false,
      ownership: 'orca-managed'
    })

    savedSettingsUpdates.length = 0
    store.setState(store.getInitialState(), true)
    store.setState({
      workspaceSessionReady: true,
      settings: {
        ...getDefaultSettings('/tmp'),
        autoPinWorktreeChatTabs: true,
        confirmClosePinnedTab: false,
        skipCloseTerminalWithRunningProcessConfirm: true
      },
      repos: [
        GIT_REPO,
        { ...GIT_REPO, id: LEGACY_REPO_ID, path: '/repos/legacy', displayName: 'legacy' }
      ],
      worktreesByRepo: {
        [GIT_REPO_ID]: [authoritativeOrca],
        [LEGACY_REPO_ID]: [legacyOrca, legacyExternal]
      },
      detectedWorktreesByRepo: {
        [GIT_REPO_ID]: {
          repoId: GIT_REPO_ID,
          authoritative: true,
          source: 'git',
          worktrees: [authoritativeOrca]
        },
        [LEGACY_REPO_ID]: {
          repoId: LEGACY_REPO_ID,
          authoritative: true,
          source: 'session-fallback',
          worktrees: [legacyOrca, legacyExternal]
        }
      }
    })

    const legacyOrcaChat = store.getState().createUnifiedTab(LEGACY_ORCA_WT_ID, 'agent-session', {
      entityId: 'session-legacy-orca',
      label: 'Legacy Orca chat'
    })
    const legacyExternalChat = store
      .getState()
      .createUnifiedTab(LEGACY_EXTERNAL_WT_ID, 'agent-session', {
        entityId: 'session-legacy-external',
        label: 'Legacy external chat'
      })
    const authoritativeOrcaChat = store
      .getState()
      .createUnifiedTab(GIT_DETECTED_ORCA_WT_ID, 'agent-session', {
        entityId: 'session-authoritative-orca',
        label: 'Authoritative Orca chat'
      })

    main = await drawTabsFromMain(store)
    disposeAutoPin = installWorktreeChatAutoPin(store)
    await main.settle()

    expect(isTabPinned(LEGACY_ORCA_WT_ID, legacyOrcaChat.id)).toBe(true)
    expect(isTabPinned(LEGACY_EXTERNAL_WT_ID, legacyExternalChat.id)).toBe(false)
    expect(isTabPinned(GIT_DETECTED_ORCA_WT_ID, authoritativeOrcaChat.id)).toBe(true)

    // External legacy worktree chat closes without mandatory confirmation even if manually pinned.
    store.getState().pinTab(legacyExternalChat.id)
    await main.settle()
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: LEGACY_EXTERNAL_WT_ID, tabId: legacyExternalChat.id }
    })
    await main.settle()
    expect(store.getState().pinnedTabCloseConfirm).toBeNull()
    expect(hasTab(LEGACY_EXTERNAL_WT_ID, legacyExternalChat.id)).toBe(false)
  })

  it('preserves per-row listingSource across multi-host twin merges in either refresh order', () => {
    const TWIN_REPO_ID = 'repo-mixed-source'
    const LOCAL_WT_ID = `${TWIN_REPO_ID}::/workspaces/local-orca`
    const LEGACY_EXT_WT_ID = `${TWIN_REPO_ID}::/external/remote-ext`

    const localGitResult = {
      repoId: TWIN_REPO_ID,
      authoritative: true,
      source: 'git' as const,
      worktrees: [
        detected({
          id: LOCAL_WT_ID,
          repoId: TWIN_REPO_ID,
          path: '/workspaces/local-orca',
          hostId: 'local',
          isMainWorktree: false,
          ownership: 'orca-managed'
        })
      ]
    }
    const remoteFallbackResult = {
      repoId: TWIN_REPO_ID,
      authoritative: true,
      source: 'session-fallback' as const,
      worktrees: [
        detected({
          id: LEGACY_EXT_WT_ID,
          repoId: TWIN_REPO_ID,
          path: '/external/remote-ext',
          hostId: 'runtime:legacy-box',
          runtimeOwnerEnvironmentId: 'legacy-box',
          isMainWorktree: false,
          ownership: 'orca-managed'
        })
      ]
    }

    const assertEligibility = (
      mergedDetected: ReturnType<typeof mergeDetectedWorktreesForHost>
    ): void => {
      store.setState(store.getInitialState(), true)
      store.setState({
        workspaceSessionReady: true,
        settings: { ...getDefaultSettings('/tmp'), autoPinWorktreeChatTabs: true },
        repos: [
          { ...GIT_REPO, id: TWIN_REPO_ID, executionHostId: 'local' },
          { ...GIT_REPO, id: TWIN_REPO_ID, executionHostId: 'runtime:legacy-box' }
        ],
        worktreesByRepo: {
          [TWIN_REPO_ID]: mergedDetected.worktrees
        },
        detectedWorktreesByRepo: {
          [TWIN_REPO_ID]: mergedDetected
        }
      })

      expect(isOrcaCreatedGitWorktree(store.getState(), LOCAL_WT_ID, 'local')).toBe(true)
      expect(
        isOrcaCreatedGitWorktree(store.getState(), LEGACY_EXT_WT_ID, 'runtime:legacy-box')
      ).toBe(false)
    }

    // Order 1: authoritative git refresh first, then legacy session-fallback refresh overwrites repo source.
    const gitFirst = mergeDetectedWorktreesForHost(undefined, localGitResult, 'local', {})
    const gitThenFallback = mergeDetectedWorktreesForHost(
      gitFirst,
      remoteFallbackResult,
      'runtime:legacy-box',
      {}
    )
    expect(gitThenFallback.source).toBe('session-fallback')
    assertEligibility(gitThenFallback)

    // Order 2: legacy session-fallback refresh first, then authoritative git refresh overwrites repo source.
    const fallbackFirst = mergeDetectedWorktreesForHost(
      undefined,
      remoteFallbackResult,
      'runtime:legacy-box',
      {}
    )
    const fallbackThenGit = mergeDetectedWorktreesForHost(
      fallbackFirst,
      localGitResult,
      'local',
      {}
    )
    expect(fallbackThenGit.source).toBe('git')
    assertEligibility(fallbackThenGit)
  })
})
