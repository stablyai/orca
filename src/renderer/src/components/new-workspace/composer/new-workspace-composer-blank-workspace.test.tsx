// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AddRepoPathOptions, NonGitFolderAddResult } from '@/store/repos/repo-state'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }))

const host = vi.hoisted(() => ({
  pickFolder: vi.fn<() => Promise<string | null>>(),
  addNonGitFolder:
    vi.fn<(path: string, options?: AddRepoPathOptions) => Promise<NonGitFolderAddResult | null>>(),
  closeModal: vi.fn()
}))

vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: { state: 'settled', pickerContext: { executionHostId: 'local' } },
    hostCapabilities: [],
    hostOnline: true,
    preferences: {
      agentLaunchChoices: {},
      defaultTuiAgent: undefined,
      disabledTuiAgents: undefined
    },
    preferencesPending: false,
    preferencesInherited: false,
    contextKey: 'local',
    selectionFor: () => ({ ready: true })
  })
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  useAgentsOfferedForLaunch: () => new Set<string>()
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program', () => ({
  agentChoicePending: () => false
}))
vi.mock('@/hooks/useComposerState', () => ({
  useComposerState: () => ({
    cardProps: {
      detectedAgentIds: new Set<string>(),
      projectOptions: [],
      selectedRepoIsGit: true,
      name: '',
      note: '',
      smartNameSelection: null
    },
    composerRef: { current: null },
    onComposerNodeChange: () => {},
    nameInputRef: { current: null },
    submitQuick: vi.fn(async () => {}),
    createDisabled: false,
    selectAddedProjectRepo: () => {},
    selectAddedProjectGroup: () => {}
  })
}))
vi.mock('@/components/new-workspace/composer/NewWorkspaceComposerCard', () => ({
  default: ({ onOpenFolderAsBlankWorkspace }: { onOpenFolderAsBlankWorkspace?: () => void }) => (
    <button
      type="button"
      disabled={!onOpenFolderAsBlankWorkspace}
      onClick={() => void onOpenFolderAsBlankWorkspace?.()}
    >
      Open folder
    </button>
  )
}))
vi.mock('@/components/ui/dialog', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass
  }
})
vi.mock('../project-selection/use-composer-hosted-add-project', () => ({
  useComposerHostedAddProject: () => ({ addProjectOpen: false, nestedDialogCount: 0 })
}))

const { default: NewWorkspaceComposerModal } = await import('./NewWorkspaceComposerModal')

beforeEach(() => {
  Object.assign(window, { api: { repos: { pickFolder: host.pickFolder } } })
  useAppStore.setState({
    activeModal: 'new-workspace-composer',
    modalData: {},
    settings: { ...getDefaultSettings('/home'), defaultTuiAgent: null, disabledTuiAgents: [] },
    addNonGitFolder: host.addNonGitFolder,
    closeModal: host.closeModal
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.clearAllMocks()
})

async function openFolderAsBlankWorkspace(): Promise<void> {
  render(<NewWorkspaceComposerModal />)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }))
  })
}

it('reuses or creates the folder project for the picked folder and closes the composer', async () => {
  host.pickFolder.mockResolvedValue('/Users/me/notes')
  host.addNonGitFolder.mockResolvedValue({
    repo: {
      id: 'repo-notes',
      path: '/Users/me/notes',
      displayName: 'notes',
      badgeColor: '#000000',
      addedAt: 0
    },
    workspaceActivation: { opened: { primaryTabId: null } }
  })

  await openFolderAsBlankWorkspace()

  expect(host.addNonGitFolder).toHaveBeenCalledWith('/Users/me/notes', {
    runtimeEnvironmentId: null,
    preserveExistingHookTrust: true
  })
  expect(host.closeModal).toHaveBeenCalledTimes(1)
})

it('leaves the composer open when the folder workspace does not open', async () => {
  host.pickFolder.mockResolvedValue('/Users/me/notes')
  host.addNonGitFolder.mockResolvedValue({
    repo: {
      id: 'repo-notes',
      path: '/Users/me/notes',
      displayName: 'notes',
      badgeColor: '#000000',
      addedAt: 0
    },
    workspaceActivation: { refused: { reason: 'path-blocked', failureNotified: true } }
  })

  await openFolderAsBlankWorkspace()

  expect(host.closeModal).not.toHaveBeenCalled()
})

it('leaves another modal open when it replaces the composer while the add is pending', async () => {
  host.pickFolder.mockResolvedValue('/Users/me/notes')
  let resolveAdd: (result: NonGitFolderAddResult | null) => void = () => {}
  const pendingAdd = new Promise<NonGitFolderAddResult | null>((resolve) => {
    resolveAdd = resolve
  })
  host.addNonGitFolder.mockReturnValue(pendingAdd)

  await openFolderAsBlankWorkspace()

  useAppStore.setState({ activeModal: 'confirm-non-git-folder', modalData: {} })
  await act(async () => {
    resolveAdd({
      repo: {
        id: 'repo-notes',
        path: '/Users/me/notes',
        displayName: 'notes',
        badgeColor: '#000000',
        addedAt: 0
      },
      workspaceActivation: { opened: { primaryTabId: null } }
    })
    await pendingAdd
  })

  expect(host.closeModal).not.toHaveBeenCalled()
})

it('leaves a reopened composer open when the add resolves after a dismiss and reopen', async () => {
  host.pickFolder.mockResolvedValue('/Users/me/notes')
  let resolveAdd: (result: NonGitFolderAddResult | null) => void = () => {}
  const pendingAdd = new Promise<NonGitFolderAddResult | null>((resolve) => {
    resolveAdd = resolve
  })
  host.addNonGitFolder.mockReturnValue(pendingAdd)

  await openFolderAsBlankWorkspace()

  useAppStore.setState({ activeModal: 'none', modalData: {} })
  useAppStore.setState({ activeModal: 'new-workspace-composer', modalData: {} })
  await act(async () => {
    resolveAdd({
      repo: {
        id: 'repo-notes',
        path: '/Users/me/notes',
        displayName: 'notes',
        badgeColor: '#000000',
        addedAt: 0
      },
      workspaceActivation: { opened: { primaryTabId: null } }
    })
    await pendingAdd
  })

  expect(host.closeModal).not.toHaveBeenCalled()
})

it('leaves the composer open when the folder picker is dismissed', async () => {
  host.pickFolder.mockResolvedValue(null)

  await openFolderAsBlankWorkspace()

  expect(host.addNonGitFolder).not.toHaveBeenCalled()
  expect(host.closeModal).not.toHaveBeenCalled()
})

it('reports the folder picker failure and leaves the composer open', async () => {
  host.pickFolder.mockRejectedValue(
    new Error("Error invoking remote method 'repos:pickFolder': Error: dialog unavailable")
  )

  await openFolderAsBlankWorkspace()

  expect(toast.error).toHaveBeenCalledWith('dialog unavailable')
  expect(host.addNonGitFolder).not.toHaveBeenCalled()
  expect(host.closeModal).not.toHaveBeenCalled()
})

it('leaves the composer open when adding the folder fails', async () => {
  host.pickFolder.mockResolvedValue('/Users/me/notes')
  host.addNonGitFolder.mockResolvedValue(null)

  await openFolderAsBlankWorkspace()

  expect(host.addNonGitFolder).toHaveBeenCalledTimes(1)
  expect(host.closeModal).not.toHaveBeenCalled()
})

it('leaves the composer open when no folder workspace was revealed', async () => {
  host.pickFolder.mockResolvedValue('/Users/me/notes')
  host.addNonGitFolder.mockResolvedValue({
    repo: {
      id: 'repo-notes',
      path: '/Users/me/notes',
      displayName: 'notes',
      badgeColor: '#000000',
      addedAt: 0
    },
    workspaceActivation: null
  })

  await openFolderAsBlankWorkspace()

  expect(host.closeModal).not.toHaveBeenCalled()
})

it('tells the user the folder is open in another window and keeps the composer open', async () => {
  host.pickFolder.mockResolvedValue('/Users/me/notes')
  host.addNonGitFolder.mockResolvedValue({
    repo: {
      id: 'repo-notes',
      path: '/Users/me/notes',
      displayName: 'notes',
      badgeColor: '#000000',
      addedAt: 0
    },
    workspaceActivation: { refused: { reason: 'owned-by-other-window', failureNotified: true } }
  })

  await openFolderAsBlankWorkspace()

  expect(host.closeModal).not.toHaveBeenCalled()
  expect(toast.info).toHaveBeenCalledWith('Folder is open in another window', {
    description: 'Switch to that window to use notes.'
  })
})
