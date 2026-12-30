import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RepositoryRemoveProjectSection } from './RepositoryRemoveProjectSection'

const repo: Repo = {
  id: 'repo-1',
  path: '/Users/dev/orca',
  displayName: 'orca',
  badgeColor: '#3b82f6',
  addedAt: 0
}

function setup(id: string, hostId: ProjectHostSetup['hostId'], path: string): ProjectHostSetup {
  return {
    id,
    projectId: 'project-1',
    hostId,
    repoId: `repo-${id}`,
    path,
    displayName: 'orca',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 0,
    updatedAt: 0
  }
}

const setups = [
  setup('a', 'local', '/Users/dev/orca'),
  setup('b', 'local', '/Users/dev/orca/workspaces/orca'),
  setup('c', 'ssh:openclaw', '/home/dev/orca')
]

const entry = { title: 'Remove project', description: '', keywords: ['remove'] }

export const collapsed = defineFixture({
  width: 720,
  render: () => (
    <RepositoryRemoveProjectSection
      repo={repo}
      setups={setups}
      removalScope="project"
      activeCheckout={setups[0]}
      searchEntry={entry}
      forceVisible
      removeProject={() => {}}
      removeCheckout={() => {}}
    />
  )
})

export const singleHost = defineFixture({
  width: 720,
  render: () => (
    <RepositoryRemoveProjectSection
      repo={repo}
      setups={[setups[0]]}
      removalScope="project"
      activeCheckout={setups[0]}
      searchEntry={entry}
      forceVisible
      removeProject={() => {}}
      removeCheckout={() => {}}
    />
  )
})

export const expanded = defineFixture({
  ...collapsed,
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')?.click()
  }
})

export const confirmDialog = defineFixture({
  ...collapsed,
  interact: (frame) => {
    ;[...frame.querySelectorAll<HTMLButtonElement>('button')]
      .findLast((button) => button.textContent?.includes('Remove…'))
      ?.click()
  }
})

export const confirmCheckoutDialog = defineFixture({
  ...collapsed,
  interact: (frame) => {
    ;[...frame.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes('Remove…'))
      ?.click()
  }
})

const WORKTREE_ID = 'repo-a::/Users/dev/orca'
const GONE_ID = 'repo-a::/Users/dev/orca-old'

export const confirmDialogLosesTexts = defineFixture({
  ...confirmDialog,
  store: {
    worktreesByRepo: {
      'repo-a': [makeWorktree({ id: WORKTREE_ID, repoId: 'repo-a', path: '/Users/dev/orca' })]
    },
    unifiedTabsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: 'chat',
          entityId: 'chat',
          groupId: 'group',
          worktreeId: WORKTREE_ID,
          contentType: 'agent-session',
          label: 'Fix login',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    },
    strandedEditorDrafts: {
      [GONE_ID]: [
        {
          filePath: '/Users/dev/orca-old/notes.md',
          relativePath: 'notes.md',
          worktreeId: GONE_ID,
          language: 'markdown',
          dirtyDraftContent: 'Keep the old flow',
          workspaceMissing: true
        }
      ]
    }
  },
  setup: () => {
    updateNativeChatComposerDraft(
      'agent-session:chat',
      {
        text: 'Also check the refresh token',
        owner: { workspaceId: WORKTREE_ID, executionHostId: 'local' }
      },
      'deferred'
    )
  }
})
