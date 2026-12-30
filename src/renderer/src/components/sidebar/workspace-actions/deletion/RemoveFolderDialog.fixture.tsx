import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AppState } from '@/store/types'
import { deleteNativeChatComposerDraftsWhere } from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { useWslBridgeDistroRegistry } from '@/components/wsl-move/wsl-bridge-distro-registry'
import RemoveFolderDialog from './RemoveFolderDialog'

const repo: Repo = {
  id: 'orca',
  path: '/Users/me/orca/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 1
}

const mainWorktree: Worktree = {
  id: 'orca::/Users/me/orca/orca',
  repoId: repo.id,
  path: '/Users/me/orca/orca',
  displayName: 'orca',
  branch: 'main',
  head: 'abc123',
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

function linkedWorktree(name: string): Worktree {
  const path = `/Users/me/orca/workspaces/orca/${name}`
  return {
    ...mainWorktree,
    id: `orca::${path}`,
    path,
    displayName: name,
    branch: name,
    isMainWorktree: false
  }
}

/** One unsaved file, two unsent messages and two slept terminals in `workspaceId`. */
function textsOf(workspaceId: string): { store: Partial<AppState>; setup: () => void } {
  const tabs = ['tab-1', 'tab-2'].map((id, sortOrder): TerminalTab => ({
    id,
    ptyId: null,
    worktreeId: workspaceId,
    title: 'bash',
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: 1
  }))
  return {
    store: {
      openFiles: [
        {
          id: `${workspaceId}::src/login.ts`,
          filePath: '/home/me/app/src/login.ts',
          relativePath: 'src/login.ts',
          worktreeId: workspaceId,
          language: 'typescript',
          isDirty: true,
          mode: 'edit'
        }
      ],
      tabsByWorktree: { [workspaceId]: tabs },
      terminalLayoutsByTabId: Object.fromEntries(
        tabs.map(({ id }) => [
          id,
          {
            root: { type: 'leaf', leafId: 'leaf' },
            activeLeafId: 'leaf',
            expandedLeafId: null,
            ptyIdsByLeafId: { leaf: `${workspaceId}@@${id}` }
          }
        ])
      )
    },
    setup: () => {
      for (const id of ['chat-1', 'chat-2']) {
        updateNativeChatComposerDraft(
          `agent-session:${id}`,
          {
            text: 'Also check the refresh token',
            owner: { workspaceId, executionHostId: 'local' }
          },
          'deferred'
        )
      }
    }
  }
}

function dialogFixture(
  linkedNames: readonly string[],
  modalData: Record<string, string> = {},
  texts?: ReturnType<typeof textsOf>
) {
  return defineFixture({
    width: 640,
    setup: () => {
      // Fixtures share a page, and drafts live outside the store it resets.
      deleteNativeChatComposerDraftsWhere(() => true)
      texts?.setup()
    },
    store: {
      activeModal: 'confirm-remove-folder',
      modalData: { repoId: repo.id, displayName: repo.displayName, hostId: 'local', ...modalData },
      repos: [repo],
      worktreesByRepo: { [repo.id]: [mainWorktree, ...linkedNames.map(linkedWorktree)] },
      ...texts?.store
    },
    render: () => (
      <div className={texts ? 'h-[420px] bg-background' : 'h-[300px] bg-background'}>
        <RemoveFolderDialog />
      </div>
    )
  })
}

export const noWorkspaces = dialogFixture([])

export const oneWorkspace = dialogFixture(['fix-login'])

export const severalWorkspaces = dialogFixture(['fix-login', 'docs-refresh', 'perf-sweep'])

export const alsoOnWslHost = dialogFixture([], { alsoOnWslHost: 'Ubuntu' })

export const deletesContainer = dialogFixture(
  [],
  { hostId: 'runtime:box' },
  {
    setup: () => {},
    store: {
      ephemeralVmRuntimesByWorkspaceId: {
        'workspace-1': {
          id: 'orca-ws-0123456789ab',
          workspaceId: 'workspace-1',
          status: 'running',
          runtimeEnvironmentId: 'box',
          canSuspend: false
        }
      }
    }
  }
)

/** An offline WSL project whose distro was unregistered. */
export const distroNotInstalled = defineFixture({
  width: 640,
  setup: () =>
    useWslBridgeDistroRegistry.setState({
      checked: true,
      registry: { registered: new Set(['debian']), wsl1: new Set() }
    }),
  store: {
    wslBridgeOffline: true,
    activeModal: 'confirm-remove-folder',
    modalData: { repoId: repo.id, displayName: repo.displayName, hostId: 'local' },
    repos: [{ ...repo, path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca' }]
  },
  render: () => (
    <div className="h-[300px] bg-background">
      <RemoveFolderDialog />
    </div>
  )
})

const projectTexts = textsOf(mainWorktree.id)
const goneWorktree = linkedWorktree('old-login')

export const losesTexts = dialogFixture(
  [],
  {},
  {
    ...projectTexts,
    store: {
      ...projectTexts.store,
      strandedEditorDrafts: {
        [goneWorktree.id]: [
          {
            filePath: `${goneWorktree.path}/notes.md`,
            relativePath: 'notes.md',
            worktreeId: goneWorktree.id,
            language: 'markdown',
            dirtyDraftContent: 'Keep the old flow',
            workspaceMissing: true
          }
        ]
      }
    }
  }
)

const FOLDER_ID = 'notes'

export const folderWorkspaceLosesTexts = dialogFixture(
  [],
  { repoId: '', folderWorkspaceId: FOLDER_ID, displayName: 'notes' },
  textsOf(folderWorkspaceKey(FOLDER_ID))
)
