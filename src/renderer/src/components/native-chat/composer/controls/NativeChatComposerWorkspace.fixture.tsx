import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { NativeChatComposerWorkspace } from './NativeChatComposerWorkspace'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { useAppStore } from '@/store'

function workspaceFixture({
  branch = 'master',
  width = 640,
  hostId = 'local',
  switchable = false,
  showList = false,
  folder = false,
  checkout = 'orca',
  expectedCheckout = checkout,
  isMainWorktree = true,
  openBranchPicker = false,
  folderName = 'notes',
  machineName = '',
  fontSize
}: {
  branch?: string
  width?: number
  hostId?: 'local' | `runtime:${string}` | `ssh:${string}`
  switchable?: boolean
  showList?: boolean
  folder?: boolean
  checkout?: string
  expectedCheckout?: string
  isMainWorktree?: boolean
  openBranchPicker?: boolean
  folderName?: string
  machineName?: string
  fontSize?: number
} = {}) {
  const repo: Repo = {
    id: 'composer-preview',
    path: '/preview/orca',
    displayName: 'orca',
    badgeColor: '',
    addedAt: 1,
    kind: folder ? 'folder' : 'git',
    executionHostId: hostId
  }
  const workspace: Worktree = {
    id: `${repo.id}::${repo.path}`,
    repoId: repo.id,
    hostId,
    instanceId: 'composer-preview-instance',
    path: repo.path,
    displayName: folder ? folderName : checkout,
    branch: folder ? '' : branch,
    head: folder ? '' : 'a1b2c3d4e5f6',
    isBare: false,
    isMainWorktree,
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
  return defineFixture({
    width,
    store: {
      repos: [repo],
      worktreesByRepo: { [repo.id]: [workspace] },
      unifiedTabsByWorktree: {
        [workspace.id]: [
          {
            id: 'composer-preview-tab',
            entityId: 'composer-preview-session',
            contentType: 'agent-session',
            agentSessionAgent: 'codex',
            worktreeId: workspace.id,
            groupId: 'preview',
            executionHostId: hostId,
            label: 'Chat',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      }
    },
    setup: () => {
      useAppStore.setState((state) => ({
        settings: { ...getDefaultSettings('/home/fixture'), ...state.settings, machineName }
      }))
    },
    render: () => (
      <div
        className="native-chat-appearance bg-background py-3"
        style={
          fontSize ? nativeChatAppearanceStyle({ nativeChatAppearance: { fontSize } }) : undefined
        }
      >
        {showList && <div className="h-64" />}
        <NativeChatComposerWorkspace
          terminalTabId="composer-preview-tab"
          threadLocation={
            switchable
              ? { sessionId: 'composer-preview-session', workspaceId: workspace.id }
              : undefined
          }
        />
      </div>
    ),
    interact: async (frame) => {
      if (switchable) {
        const trigger = frame.querySelector<HTMLButtonElement>(
          '[aria-label="Change thread folder"]'
        )
        const copy = frame.querySelector<HTMLButtonElement>('[aria-label="Copy folder name"]')
        if (!trigger || !copy || !trigger.offsetWidth || !copy.offsetWidth) {
          throw new Error('Missing thread actions')
        }
        if (showList) {
          trigger.click()
        }
        return
      }
      if (machineName) {
        const machine = frame.querySelector<HTMLElement>(`[title="${machineName}"]`)
        if (!machine || machine.getBoundingClientRect().width === 0) {
          throw new Error('The large-text case must include the visible machine context')
        }
      }
      if (folder) {
        const folderButton = frame.querySelector<HTMLButtonElement>(
          `[aria-label="Copy ${folderName}"]`
        )
        if (!folderButton) {
          throw new Error('The folder chip must be present')
        }
        if (folderButton.textContent !== folderName) {
          throw new Error('The folder chip must show only the folder name, with no kind suffix')
        }
        const name = folderButton.querySelector('span')
        const row = folderButton.closest<HTMLElement>('[class~="@container"]')
        if (
          !name ||
          !row ||
          folderButton.getBoundingClientRect().right > row.getBoundingClientRect().right + 1
        ) {
          throw new Error('The folder chip must fit inside the composer footer')
        }
        if (folderName.length > 40 && name.scrollWidth <= name.clientWidth) {
          throw new Error('A long folder name must truncate in a narrow composer')
        }
        return
      }
      const button =
        frame.querySelector<HTMLButtonElement>('[aria-label^="Switch branch:"]') ??
        Array.from(frame.querySelectorAll<HTMLButtonElement>('button')).at(-1)
      if (!button) {
        throw new Error('The workspace identity control must be present')
      }
      if (button) {
        const expectedAction = !branch
          ? 'Copy Commit a1b2c3d (not a branch)'
          : hostId.startsWith('ssh:')
            ? `Copy ${branch}`
            : `Switch branch: ${branch}`
        if (button.getAttribute('aria-label') !== expectedAction) {
          throw new Error('The identity control must retain its switch or copy action')
        }
        const label = button.querySelector('span')
        const icon = button.querySelector('svg')
        const row = button.closest<HTMLElement>('[class~="@container"]')
        if (
          !label ||
          !row ||
          button.getBoundingClientRect().right > row.getBoundingClientRect().right + 1
        ) {
          throw new Error('The branch control must fit inside the composer footer')
        }
        if (
          (branch === 'master' || !branch) &&
          button.getBoundingClientRect().right - label.getBoundingClientRect().right > 16
        ) {
          throw new Error('The branch hover target must end beside its short label')
        }
        if (width === 260 && label.scrollWidth <= label.clientWidth) {
          throw new Error('A long branch name must truncate in a narrow composer')
        }
        if (
          !icon ||
          icon.getBoundingClientRect().width === 0 ||
          icon.getBoundingClientRect().left < button.getBoundingClientRect().left ||
          icon.getBoundingClientRect().right > button.getBoundingClientRect().right
        ) {
          throw new Error('The branch control must have room for its icon')
        }
        const checkoutButton = frame.querySelector<HTMLButtonElement>(
          `[aria-label="Copy ${expectedCheckout}"]`
        )
        if (expectedCheckout !== checkout) {
          const checkoutLabel = checkoutButton?.querySelector('span')
          if (!checkoutButton || checkoutLabel?.textContent !== expectedCheckout) {
            throw new Error(
              `The checkout chip must display "${expectedCheckout}" instead of duplicating the branch`
            )
          }
        }
        const checkoutName = checkoutButton?.querySelector('span')
        if (checkoutButton && checkoutButton.textContent !== checkoutName?.textContent) {
          throw new Error('The checkout chip must show only the checkout name, with no kind suffix')
        }
        if (
          checkoutButton &&
          checkoutName &&
          checkoutButton.getBoundingClientRect().width > 0 &&
          checkoutName.getBoundingClientRect().right > button.getBoundingClientRect().left
        ) {
          throw new Error('The checkout label must not overlap the branch control')
        }
        // Freeze the primitive's hover colours for a deterministic hover preview.
        button.style.backgroundColor = frame.closest('.dark')
          ? 'color-mix(in srgb, var(--accent) 50%, transparent)'
          : 'var(--accent)'
        button.style.color = 'var(--accent-foreground)'
        if (openBranchPicker) {
          button.click()
          let copyBranchButton: HTMLButtonElement | null = null
          for (let attempt = 0; attempt < 20; attempt += 1) {
            copyBranchButton = document.querySelector<HTMLButtonElement>(
              'button[aria-label="Copy branch name"]'
            )
            if (copyBranchButton) {
              break
            }
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          if (!copyBranchButton) {
            throw new Error(
              'The branch picker must still offer Copy branch name when localBranches has not loaded'
            )
          }
        }
      }
    }
  })
}

export const shortBranch = workspaceFixture()
export const branchNamedWorktree = workspaceFixture({
  branch: 'worktree-branch-name',
  checkout: 'worktree-branch-name',
  expectedCheckout: 'orca',
  isMainWorktree: false
})
export const branchNamedMainCheckout = workspaceFixture({
  branch: 'main',
  checkout: 'main',
  expectedCheckout: 'orca',
  isMainWorktree: true
})
export const branchNamedWorktreePicker = workspaceFixture({
  branch: 'worktree-branch-name',
  checkout: 'worktree-branch-name',
  expectedCheckout: 'orca',
  isMainWorktree: false,
  openBranchPicker: true
})
export const longBranch = workspaceFixture({
  branch: 'feature/keep-the-composer-branch-button-within-a-narrow-pane'
})
export const narrowBranch = workspaceFixture({
  branch: 'feature/keep-the-composer-branch-button-within-a-narrow-pane',
  width: 260
})
export const constrainedLongBranch = workspaceFixture({
  branch:
    'feature/keep-the-composer-branch-button-within-a-narrow-pane-and-preserve-the-workspace-label',
  width: 440
})
export const largeTextContext = workspaceFixture({
  width: 584,
  fontSize: 20,
  checkout: 'workspace-with-a-long-checkout-name',
  machineName: 'Brennans-development-machine-with-a-long-name'
})
export const longCheckout = workspaceFixture({
  checkout: 'feature-keep-the-composer-branch-button-within-a-narrow-pane'
})
export const largeTextLongBranch = workspaceFixture({
  width: 584,
  fontSize: 20,
  branch: 'feature/keep-the-composer-branch-button-within-a-narrow-pane',
  checkout: 'workspace-with-a-long-checkout-name',
  machineName: 'Brennans-development-machine-with-a-long-name'
})
export const remoteBranch = workspaceFixture({ hostId: 'runtime:preview-server' })
export const sshBranch = workspaceFixture({ hostId: 'ssh:preview-server' })
export const detachedCommit = workspaceFixture({ branch: '' })
export const folderWorkspace = workspaceFixture({ folder: true, width: 320 })
export const narrowLongFolder = workspaceFixture({
  folder: true,
  width: 260,
  folderName: 'quarterly-planning-notes-and-research-for-the-design-team'
})
export const newThread320 = workspaceFixture({
  width: 320,
  folder: true,
  folderName: 'Home',
  switchable: true
})
export const destinations320 = workspaceFixture({
  width: 320,
  folder: true,
  folderName: 'Home',
  switchable: true,
  showList: true
})
export const sentThread320 = workspaceFixture({
  width: 320,
  folder: true,
  folderName: 'Home',
  switchable: false
})
export const newThread390 = workspaceFixture({
  width: 390,
  folder: true,
  folderName: 'Home',
  switchable: true
})
export const destinations390 = workspaceFixture({
  width: 390,
  folder: true,
  folderName: 'Home',
  switchable: true,
  showList: true
})
export const sentThread390 = workspaceFixture({
  width: 390,
  folder: true,
  folderName: 'Home',
  switchable: false
})
export const newThread720 = workspaceFixture({
  width: 720,
  folder: true,
  folderName: 'Home',
  switchable: true
})
export const destinations720 = workspaceFixture({
  width: 720,
  folder: true,
  folderName: 'Home',
  switchable: true,
  showList: true
})
export const sentThread720 = workspaceFixture({
  width: 720,
  folder: true,
  folderName: 'Home',
  switchable: false
})
