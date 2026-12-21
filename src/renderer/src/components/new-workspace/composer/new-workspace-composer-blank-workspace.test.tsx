// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AddRepoPathOptions } from '@/store/repos/add-repo-path-options'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../shared/repository/repo-types'

const host = vi.hoisted(() => ({
  pickFolder: vi.fn<() => Promise<string | null>>(),
  addNonGitFolder: vi.fn<(path: string, options?: AddRepoPathOptions) => Promise<Repo | null>>(),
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
    id: 'repo-notes',
    path: '/Users/me/notes',
    displayName: 'notes',
    badgeColor: '#000000',
    addedAt: 0
  })

  await openFolderAsBlankWorkspace()

  expect(host.addNonGitFolder).toHaveBeenCalledWith('/Users/me/notes', {
    runtimeEnvironmentId: null
  })
  expect(host.closeModal).toHaveBeenCalledTimes(1)
})

it('leaves the composer open when the folder picker is dismissed', async () => {
  host.pickFolder.mockResolvedValue(null)

  await openFolderAsBlankWorkspace()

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
