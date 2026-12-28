// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { getEffectiveKeybindingsForAction } from '#shared/keybindings/effective'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Bot } from '#shared/bot-types'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { resolveActiveWorkspaceDeleteIntent } from './active-workspace-delete-target'
import {
  createAppCommandHandlers,
  type AppShortcutState
} from '@/app-shell/app-commands/app-command-handlers'

const initial = useAppStore.getState()

const REPO: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'repo-1',
  badgeColor: '#6366f1',
  addedAt: 1,
  kind: 'git'
}

const FEATURE_WT: Worktree = {
  id: 'repo-1::/tmp/repo-1-feat',
  instanceId: 'inst-feat',
  repoId: 'repo-1',
  path: '/tmp/repo-1-feat',
  head: 'abc123',
  branch: 'refs/heads/feat',
  isBare: false,
  isMainWorktree: false,
  displayName: 'feat',
  comment: '',
  linkedIssue: null,
  linkedLinearIssue: null,
  linkedPR: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 1,
  lastActivityAt: 1
}

const MAIN_WT: Worktree = {
  ...FEATURE_WT,
  id: 'repo-1::/tmp/repo-1',
  instanceId: 'inst-main',
  path: '/tmp/repo-1',
  branch: 'refs/heads/main',
  isMainWorktree: true,
  displayName: 'main'
}

const FOLDER_WS: FolderWorkspace = {
  id: 'folder-1',
  projectGroupId: 'group-1',
  name: 'scratch',
  folderPath: '/tmp/scratch',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1
}

function makeHandlers(overrides: Partial<AppShortcutState> = {}): Map<string, () => boolean> {
  const s = useAppStore.getState()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteActive only reads workspaceChromeActive/activeWorktreeId and invokes store-backed delete flows.
  const state = {
    activeView: s.activeView,
    activeWorktreeId: s.activeWorktreeId,
    actions: {},
    creationLayoutActive: false,
    floatingWorkspaceShortcutsActive: false,
    floatingTerminalOpen: false,
    floatingVisibleTabCount: 0,
    keybindings: s.keybindings,
    openFloatingWorkspaceMaximized: () => {},
    pluginCommands: [],
    setFloatingTerminalOpen: () => {},
    terminalShortcutPolicy: 'orca-first',
    workspaceChromeActive: true,
    ...overrides
  } as unknown as AppShortcutState
  return createAppCommandHandlers(state, undefined, 'app', true)
}

beforeEach(() => {
  useAppStore.setState(initial, true)
  useAppStore.setState({
    settings: getDefaultSettings('/fixture-home'),
    activeView: 'terminal',
    activeModal: 'none',
    repos: [REPO],
    worktreesByRepo: { 'repo-1': [MAIN_WT, FEATURE_WT] },
    folderWorkspaces: [FOLDER_WS]
  })
  publishBots([])
})

afterEach(() => {
  publishBots([])
  document.body.innerHTML = ''
  useAppStore.setState(initial, true)
})

describe('workspace.deleteActive', () => {
  it('stays opt-in by default and passes through chat prompts when bound, while yielding in plain inputs', () => {
    expect(getEffectiveKeybindingsForAction('workspace.deleteActive', 'darwin')).toEqual([])

    const overrides = { 'workspace.deleteActive': ['Mod+Shift+Backspace'] }
    const chord = {
      key: 'Backspace',
      code: 'Backspace',
      metaKey: true,
      shiftKey: true,
      ctrlKey: false,
      altKey: false
    }
    expect(
      keybindingMatchesAction('workspace.deleteActive', chord, 'darwin', overrides, {
        context: 'terminal',
        terminalShortcutPolicy: 'terminal-first'
      })
    ).toBe(true)

    const chatRoot = document.createElement('div')
    chatRoot.setAttribute('data-native-chat-root', '')
    const chatEditor = document.createElement('div')
    chatEditor.setAttribute('data-native-chat-prompt-editor', '')
    chatEditor.setAttribute('contenteditable', 'true')
    chatRoot.appendChild(chatEditor)
    document.body.appendChild(chatRoot)

    expect(
      textFieldClaimsActionKey({ ...chord, target: chatEditor }, 'workspace.deleteActive')
    ).toBe(false)

    const plainInput = document.createElement('input')
    document.body.appendChild(plainInput)
    expect(
      textFieldClaimsActionKey({ ...chord, target: plainInput }, 'workspace.deleteActive')
    ).toBe(true)
  })

  it('opens the standard delete modal for the active feature worktree', async () => {
    useAppStore.setState({
      activeWorktreeId: FEATURE_WT.id,
      activeWorkspaceKey: worktreeWorkspaceKey(FEATURE_WT.id)
    })

    expect(makeHandlers().get('workspace.deleteActive')?.()).toBe(true)
    await vi.waitFor(() => expect(useAppStore.getState().activeModal).toBe('delete-worktree'))
    expect(useAppStore.getState().modalData).toMatchObject({ worktreeId: FEATURE_WT.id })
  })

  it('refuses protected, in-flight, ambiguous-host, modal-covered, and bot/person-home targets', () => {
    // Main worktree is protected (context delete never escalates to project removal).
    useAppStore.setState({
      activeWorktreeId: MAIN_WT.id,
      activeWorkspaceKey: worktreeWorkspaceKey(MAIN_WT.id)
    })
    expect(makeHandlers().get('workspace.deleteActive')?.()).toBe(true)
    expect(useAppStore.getState().activeModal).toBe('none')

    // In-flight deletion is refused.
    useAppStore.setState({
      activeWorktreeId: FEATURE_WT.id,
      activeWorkspaceKey: worktreeWorkspaceKey(FEATURE_WT.id),
      deleteStateByWorktreeId: {
        [FEATURE_WT.id]: {
          isDeleting: true,
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    })
    expect(makeHandlers().get('workspace.deleteActive')?.()).toBe(false)

    // Host-qualified in-flight deletion is also refused.
    useAppStore.setState({
      repos: [REPO, { ...REPO, connectionId: 'box' }],
      worktreesByRepo: { 'repo-1': [MAIN_WT, { ...FEATURE_WT, hostId: 'ssh:box' }] },
      activeWorkspaceExecutionHostId: 'ssh:box',
      deleteStateByWorktreeId: {
        [composeWorktreeHostIdentity('ssh:box', FEATURE_WT.id)]: {
          isDeleting: true,
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    })
    expect(makeHandlers().get('workspace.deleteActive')?.()).toBe(false)

    // The same target resolves once nothing is in flight, so the refusal above is the delete state's.
    useAppStore.setState({ deleteStateByWorktreeId: {} })
    expect(resolveActiveWorkspaceDeleteIntent(useAppStore.getState())).toMatchObject({
      worktree: { id: FEATURE_WT.id, hostId: 'ssh:box' }
    })

    // An SSH worktree of a paired server: the row says ssh:box, the server owns the repo.
    useAppStore.setState({
      repos: [REPO, { ...REPO, connectionId: 'box', executionHostId: 'runtime:server' }],
      worktreesByRepo: {
        'repo-1': [
          MAIN_WT,
          { ...FEATURE_WT, hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'server' }
        ]
      }
    })
    expect(resolveActiveWorkspaceDeleteIntent(useAppStore.getState())).toMatchObject({
      worktree: { id: FEATURE_WT.id, hostId: 'ssh:box' }
    })
    useAppStore.setState({ repos: [REPO] })

    // Active modal blocks re-triggering.
    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [MAIN_WT, FEATURE_WT] },
      activeWorkspaceExecutionHostId: null,
      deleteStateByWorktreeId: {},
      activeModal: 'new-workspace-composer'
    })
    expect(makeHandlers().get('workspace.deleteActive')?.()).toBe(false)

    // Ambiguous host-less copy across two hosts is refused instead of guessing.
    useAppStore.setState({
      activeModal: 'none',
      activeWorkspaceExecutionHostId: null,
      worktreesByRepo: {
        'repo-1': [
          { ...FEATURE_WT, hostId: 'local' },
          { ...FEATURE_WT, hostId: 'ssh:box', instanceId: 'inst-remote' }
        ]
      }
    })
    expect(makeHandlers().get('workspace.deleteActive')?.()).toBe(false)

    // Person workspace key is refused.
    const personKey = personWorkspaceKey({
      folderWorkspaceId: FOLDER_WS.id,
      botId: 'bot-1',
      accountId: 'acc-1'
    })
    useAppStore.setState({
      activeWorktreeId: personKey,
      activeWorkspaceKey: personKey
    })
    expect(makeHandlers().get('workspace.deleteActive')?.()).toBe(false)

    // Bot home folder workspace is refused.
    const bot: Bot = {
      id: 'bot-1',
      name: 'Bot',
      hostId: 'local',
      folder: 'bot-1',
      folderWorkspaceId: FOLDER_WS.id,
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: {
        needsPermission: false,
        taskComplete: false,
        couldNotFinish: false
      },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null,
      createdAt: 1,
      updatedAt: 1
    }
    publishBots([bot])
    const folderKey = folderWorkspaceKey(FOLDER_WS.id)
    useAppStore.setState({
      activeWorktreeId: folderKey,
      activeWorkspaceKey: folderKey
    })
    expect(makeHandlers().get('workspace.deleteActive')?.()).toBe(false)
  })

  it('resolves folder workspaces with inherited group SSH host and refuses ambiguous multi-host folders', () => {
    const folderKey = folderWorkspaceKey(FOLDER_WS.id)
    useAppStore.setState({
      activeWorktreeId: folderKey,
      activeWorkspaceKey: folderKey,
      activeWorkspaceExecutionHostId: 'ssh:box',
      projectGroups: [
        {
          id: 'group-1',
          name: 'Remote Group',
          parentPath: null,
          connectionId: 'box',
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      folderWorkspaces: [{ ...FOLDER_WS, executionHostId: null, connectionId: null }]
    })

    expect(resolveActiveWorkspaceDeleteIntent(useAppStore.getState())).toEqual({
      kind: 'folder',
      folderWorkspaceId: FOLDER_WS.id,
      executionHostId: 'ssh:box'
    })

    // Ambiguous same-id folders across two hosts without an active host must not guess.
    useAppStore.setState({
      activeWorkspaceExecutionHostId: null,
      folderWorkspaces: [
        { ...FOLDER_WS, executionHostId: 'local' },
        { ...FOLDER_WS, executionHostId: 'ssh:box' }
      ]
    })
    expect(resolveActiveWorkspaceDeleteIntent(useAppStore.getState())).toBeNull()
  })
})
