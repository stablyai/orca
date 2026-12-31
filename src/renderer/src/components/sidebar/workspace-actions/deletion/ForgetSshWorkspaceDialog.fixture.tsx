import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { SshConnectionStatus } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { deleteNativeChatComposerDraftsWhere } from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { useWslBridgeDistroRegistry } from '@/components/wsl-move/wsl-bridge-distro-registry'
import ForgetSshWorkspaceDialog from './ForgetSshWorkspaceDialog'
import type { SshWorkspaceForgetResolution } from './ssh-workspace-forget-resolution'

const WORKTREE_ID = 'repo-1::/home/dev/fix-login'

function unsavedFile(name: string): OpenFile {
  return {
    id: `${WORKTREE_ID}::${name}`,
    filePath: `/home/dev/fix-login/${name}`,
    relativePath: name,
    worktreeId: WORKTREE_ID,
    language: 'typescript',
    isDirty: true,
    mode: 'edit'
  }
}

function dialogFixture(
  resolution: SshWorkspaceForgetResolution,
  options: {
    status?: SshConnectionStatus
    unsaved?: boolean
    unsent?: boolean
    distroGone?: boolean
  } = {}
) {
  return defineFixture({
    width: 640,
    setup: () => {
      // Fixtures share a page, and drafts live outside the store it resets.
      deleteNativeChatComposerDraftsWhere(() => true)
      useWslBridgeDistroRegistry.setState({
        registry: options.distroGone ? { registered: new Set(['debian']), wsl1: new Set() } : null
      })
      if (options.unsent) {
        updateNativeChatComposerDraft(
          'agent-session:chat-1',
          {
            text: 'Also check the refresh token',
            owner: { workspaceId: WORKTREE_ID, executionHostId: 'local' }
          },
          'deferred'
        )
      }
    },
    store: {
      modalData: { worktreeId: WORKTREE_ID, displayName: 'fix-login', resolution },
      sshTargetLabels: new Map([['devbox-2', 'devbox-2']]),
      removedSshTargetLabels: new Map([['devbox-old', 'devbox-2']]),
      sshConnectionStates: new Map(
        options.status
          ? [
              [
                'devbox-2',
                { targetId: 'devbox-2', status: options.status, error: null, reconnectAttempt: 0 }
              ]
            ]
          : []
      ),
      openFiles: options.unsaved ? [unsavedFile('src/login.ts'), unsavedFile('src/session.ts')] : []
    },
    render: () => (
      <div className="h-[300px] bg-background">
        <ForgetSshWorkspaceDialog />
      </div>
    )
  })
}

export const disconnectedHost = dialogFixture(
  { kind: 'saved', targetId: 'devbox-2' },
  { status: 'disconnected' }
)

export const connectedHostWithUnsavedFiles = dialogFixture(
  { kind: 'saved', targetId: 'devbox-2' },
  { status: 'connected', unsaved: true }
)

export const removedHost = dialogFixture({ kind: 'ghost', targetId: 'devbox-old' })

export const wslOfflineLosesTexts = dialogFixture(
  { kind: 'wsl-offline', distro: 'Ubuntu', executionHostId: 'local' },
  { unsaved: true, unsent: true }
)

export const wslOfflineDistroGone = dialogFixture(
  { kind: 'wsl-offline', distro: 'Ubuntu', executionHostId: 'local' },
  { distroGone: true }
)
