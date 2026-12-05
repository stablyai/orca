import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { createUntitledMarkdownFileWithTemplateSelection } from '../../../lib/editor/file-operations/create-untitled-markdown'
import { getConnectionId } from '../../../lib/workspace/ownership/connection-context'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { focusTerminalTabSurface } from '../../terminal-pane/input/focus/focus-terminal-tab-surface'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { assertClientCreationActionAvailable } from '../../../lib/workspace/creation/surface-policy/client-creation-action-policy'
import { openDocumentInFloatingWorkspace } from './open-document-in-floating-workspace'
import type { AppState } from '@/store/types'

type FloatingWorkspaceTerminalStore = Pick<AppState, 'activeGroupIdByWorktree' | 'createTab'>

type FloatingWorkspaceMarkdownStore = Pick<AppState, 'activeGroupIdByWorktree' | 'openFile'>

export async function createFloatingWorkspaceTerminalTab(
  store: FloatingWorkspaceTerminalStore,
  shellOverride?: string,
  /** A split group's own "+"; omitted, the tab lands in the focused group. */
  groupId?: string
): Promise<void> {
  const targetGroupId = groupId ?? store.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]

  // Floating scratchpad terminals stay local; focused remote runtimes must not own or snapshot-prune them.
  const tabId = createBrowserUuid()
  store.createTab(FLOATING_TERMINAL_WORKTREE_ID, targetGroupId, shellOverride, { id: tabId })
  focusTerminalTabSurface(tabId)
}

export async function createFloatingWorkspaceBrowserTab(
  store: AppState,
  { groupId, title }: { groupId?: string; title?: string } = {}
): Promise<void> {
  assertClientCreationActionAvailable(store, FLOATING_TERMINAL_WORKTREE_ID, 'managed-browser')
  const targetGroupId = groupId ?? store.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const url = store.browserDefaultUrl ?? 'about:blank'

  // Floating browsers follow terminals’ local-only ownership rule.
  store.createBrowserTab(FLOATING_TERMINAL_WORKTREE_ID, url, {
    title:
      title ?? translate('auto.lib.floating.workspace.tab.creation.f3785eddc2', 'New Browser Tab'),
    focusAddressBar: true,
    targetGroupId,
    browserRuntimeEnvironmentId: null
  })
}

export async function createFloatingWorkspaceMarkdownTab(
  store: FloatingWorkspaceMarkdownStore,
  markdownDirectory?: string | null,
  groupId?: string
): Promise<void> {
  const targetGroupId = groupId ?? store.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const floatingMarkdownDirectory =
    markdownDirectory ?? (await window.api.app.getFloatingMarkdownDirectory())
  if (!floatingMarkdownDirectory) {
    return
  }
  const fileInfo = await createUntitledMarkdownFileWithTemplateSelection(
    floatingMarkdownDirectory,
    FLOATING_TERMINAL_WORKTREE_ID,
    getConnectionId(FLOATING_TERMINAL_WORKTREE_ID) ?? undefined,
    { kind: 'local' }
  )
  if (!fileInfo) {
    return
  }
  store.openFile(
    {
      ...fileInfo,
      language: detectLanguage(fileInfo.relativePath)
    },
    {
      preview: false,
      targetGroupId,
      suppressActiveRuntimeFallback: true
    }
  )
}

async function openFloatingMarkdownDocument(
  store: FloatingWorkspaceMarkdownStore,
  groupId?: string
): Promise<void> {
  const targetGroupId = groupId ?? store.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const document = await window.api.app.pickFloatingMarkdownDocument()
  if (document) {
    openDocumentInFloatingWorkspace(store.openFile, document, { targetGroupId })
  }
}

export function floatingWorkspaceTabCreationCommands(
  groupId?: string,
  markdownDirectory?: string | null
) {
  return {
    newTerminalTab: () =>
      void createFloatingWorkspaceTerminalTab(useAppStore.getState(), undefined, groupId),
    newTerminalWithShell: (shell: string) =>
      void createFloatingWorkspaceTerminalTab(useAppStore.getState(), shell, groupId),
    newBrowserTab: () => {
      void createFloatingWorkspaceBrowserTab(useAppStore.getState(), {
        groupId,
        title: translate(
          'auto.components.floating.terminal.FloatingTerminalPanel.8b14ba6c17',
          'New Browser Tab'
        )
      }).catch((error) => {
        toast.error(error instanceof Error ? error.message : String(error))
      })
    },
    newFileTab: async () => {
      try {
        await createFloatingWorkspaceMarkdownTab(useAppStore.getState(), markdownDirectory, groupId)
      } catch (error) {
        toast.error(
          extractIpcErrorMessage(
            error,
            translate(
              'components.toastFallbacks.markdownCreateFailed',
              'Failed to create untitled markdown file.'
            )
          )
        )
      }
    },
    openFileTab: () => {
      void openFloatingMarkdownDocument(useAppStore.getState(), groupId).catch((error) => {
        toast.error(
          extractIpcErrorMessage(
            error,
            translate(
              'components.toastFallbacks.markdownOpenFailed',
              'Failed to open markdown file.'
            )
          )
        )
      })
    }
  }
}
