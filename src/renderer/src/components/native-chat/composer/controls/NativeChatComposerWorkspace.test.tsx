// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import * as sharedBotHostCatalog from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { NativeChatComposerWorkspace } from './NativeChatComposerWorkspace'

const ORIGINAL_UPDATE_FOLDER_WORKSPACE = useAppStore.getState().updateFolderWorkspace
const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

function renderComposerWorkspace(terminalTabId: string) {
  return render(
    <TooltipProvider>
      <NativeChatComposerWorkspace terminalTabId={terminalTabId} />
    </TooltipProvider>
  )
}

function seedFolderWorkspace({
  id = 'fw-1',
  name = 'a',
  folderPath = '/Users/yao/.orca/bots/group-a',
  hostId = 'local',
  tabId = 'tab-folder-1',
  updateFolderWorkspace = vi.fn<typeof ORIGINAL_UPDATE_FOLDER_WORKSPACE>().mockResolvedValue(true)
}: {
  id?: string
  name?: string
  folderPath?: string
  hostId?: ExecutionHostId
  tabId?: string
  updateFolderWorkspace?: typeof ORIGINAL_UPDATE_FOLDER_WORKSPACE
} = {}) {
  const worktreeId = folderWorkspaceKey(id)
  const folder = makeFolderWorkspace({
    id,
    projectGroupId: 'pg-bots',
    name,
    folderPath,
    executionHostId: hostId
  })
  const tab = makeStructuredChatTab({
    id: tabId,
    worktreeId,
    entityId: `session-${tabId}`,
    executionHostId: hostId
  })
  useAppStore.setState({
    repos: [],
    projectGroups: [
      {
        id: 'pg-bots',
        name: 'Bots',
        parentPath: '/Users/yao/.orca/bots',
        executionHostId: hostId,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [folder],
    unifiedTabsByWorktree: { [worktreeId]: [tab] },
    settings: getDefaultSettings('/home/test'),
    updateFolderWorkspace
  })
  return { id, worktreeId, tabId, folderPath, updateFolderWorkspace }
}

function seedRepoWorkspace({
  kind,
  name,
  tabId
}: {
  kind: 'git' | 'folder'
  name: string
  tabId: string
}) {
  const repo: Repo = {
    id: `repo-${kind}`,
    path: `/work/${name}`,
    displayName: name,
    badgeColor: '',
    addedAt: 1,
    kind,
    executionHostId: 'local'
  }
  const worktree: Worktree = {
    id: `${repo.id}::${repo.path}`,
    repoId: repo.id,
    hostId: 'local',
    instanceId: `inst-${kind}`,
    path: repo.path,
    displayName: name,
    branch: kind === 'git' ? 'main' : '',
    head: kind === 'git' ? 'abc1234' : '',
    isBare: false,
    isMainWorktree: true,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
  const tab = makeStructuredChatTab({
    id: tabId,
    worktreeId: worktree.id,
    entityId: `session-${tabId}`,
    executionHostId: 'local'
  })
  useAppStore.setState({
    repos: [repo],
    projectGroups: [],
    folderWorkspaces: [],
    worktreesByRepo: { [repo.id]: [worktree] },
    detectedWorktreesByRepo: {},
    unifiedTabsByWorktree: { [worktree.id]: [tab] },
    settings: getDefaultSettings('/home/test'),
    updateFolderWorkspace: ORIGINAL_UPDATE_FOLDER_WORKSPACE
  })
}

beforeEach(() => {
  writeClipboardText.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('api', { ...window.api, ui: { writeClipboardText } })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState({
    repos: [],
    projectGroups: [],
    folderWorkspaces: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    unifiedTabsByWorktree: {},
    updateFolderWorkspace: ORIGINAL_UPDATE_FOLDER_WORKSPACE
  })
})

describe('NativeChatComposerWorkspace folder rename popover', () => {
  it.each<{ label: string; hostId: ExecutionHostId }>([
    { label: 'local host', hostId: 'local' },
    { label: 'runtime host', hostId: 'runtime:devbox-1' }
  ])(
    'renames a folder:<id> workspace on $label without passing folderPath and closes on success',
    async ({ hostId }) => {
      const updateFolderWorkspace = vi
        .fn<typeof ORIGINAL_UPDATE_FOLDER_WORKSPACE>()
        .mockResolvedValue(true)
      const { id, tabId, folderPath } = seedFolderWorkspace({
        id: 'fw-group-1',
        name: 'a',
        folderPath: '/Users/yao/.orca/bots/group-a',
        hostId,
        updateFolderWorkspace
      })

      renderComposerWorkspace(tabId)

      const trigger = screen.getByRole('button', { name: 'Rename folder a' })
      fireEvent.click(trigger)

      const input = await screen.findByLabelText('Folder name')
      expect(input).toHaveValue('a')
      expect(screen.getByText(folderPath)).toBeInTheDocument()

      const saveButton = screen.getByRole('button', { name: 'Save' })
      expect(saveButton).toBeDisabled()

      fireEvent.change(input, { target: { value: '   ' } })
      expect(saveButton).toBeDisabled()

      fireEvent.change(input, { target: { value: '  手游项目部  ' } })
      expect(saveButton).toBeEnabled()

      fireEvent.click(saveButton)

      await waitFor(() => {
        expect(updateFolderWorkspace).toHaveBeenCalledTimes(1)
      })
      expect(updateFolderWorkspace).toHaveBeenCalledWith(
        id,
        { name: '手游项目部' },
        { executionHostId: hostId }
      )
      const [, updatesArg] = updateFolderWorkspace.mock.calls[0]
      expect('folderPath' in updatesArg).toBe(false)

      await waitFor(() => {
        expect(screen.queryByLabelText('Folder name')).not.toBeInTheDocument()
      })
    }
  )

  it('keeps popover open with inline error on failure and supports Copy name', async () => {
    const updateFolderWorkspace = vi
      .fn<typeof ORIGINAL_UPDATE_FOLDER_WORKSPACE>()
      .mockResolvedValue(false)
    const { tabId } = seedFolderWorkspace({
      id: 'fw-fail',
      name: 'Old Name',
      updateFolderWorkspace
    })

    renderComposerWorkspace(tabId)

    fireEvent.click(screen.getByRole('button', { name: 'Rename folder Old Name' }))
    const input = await screen.findByLabelText('Folder name')

    fireEvent.click(screen.getByRole('button', { name: 'Copy name' }))
    await waitFor(() => {
      expect(writeClipboardText).toHaveBeenCalledWith('Old Name')
    })

    fireEvent.change(input, { target: { value: 'New Name' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not rename folder')
    expect(screen.getByLabelText('Folder name')).toHaveValue('New Name')
  })

  it('keeps read-only copy button without rename popover for shared bot host folders', () => {
    vi.spyOn(sharedBotHostCatalog, 'isSharedBotHost').mockReturnValue(true)
    const { tabId } = seedFolderWorkspace({
      id: 'fw-shared',
      name: 'Shared Bot',
      hostId: 'runtime:shared-peer'
    })

    renderComposerWorkspace(tabId)

    const copyButton = screen.getByRole('button', { name: 'Copy Shared Bot' })
    expect(
      screen.queryByRole('button', { name: 'Rename folder Shared Bot' })
    ).not.toBeInTheDocument()
    fireEvent.click(copyButton)
    expect(screen.queryByLabelText('Folder name')).not.toBeInTheDocument()
  })

  it.each<{ kind: 'git' | 'folder'; name: string }>([
    { kind: 'git', name: 'orca-repo' },
    { kind: 'folder', name: 'plain-folder-repo' }
  ])(
    'keeps read-only copy button without rename popover for $kind repo workspaces',
    ({ kind, name }) => {
      seedRepoWorkspace({ kind, name, tabId: `tab-${kind}` })

      renderComposerWorkspace(`tab-${kind}`)

      const copyButton = screen.getByRole('button', { name: `Copy ${name}` })
      expect(
        screen.queryByRole('button', { name: `Rename folder ${name}` })
      ).not.toBeInTheDocument()
      fireEvent.click(copyButton)
      expect(screen.queryByLabelText('Folder name')).not.toBeInTheDocument()
    }
  )
})
