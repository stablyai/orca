import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { createUntitledMarkdownFileWithTemplateSelection } from '../../../lib/editor/file-operations/create-untitled-markdown'
import { getConnectionId } from '../../../lib/workspace/ownership/connection-context'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { focusTerminalTabSurface } from '../../terminal-pane/input/focus/focus-terminal-tab-surface'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { toast } from 'sonner'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { openDocumentInFloatingWorkspace } from './open-document-in-floating-workspace'
import { translate } from '@/i18n/i18n'
import { assertClientCreationActionAvailable } from '../../../lib/workspace/creation/surface-policy/client-creation-action-policy'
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
  groupId?: string,
  title = translate('auto.lib.floating.workspace.tab.creation.f3785eddc2', 'New Browser Tab')
): Promise<void> {
  assertClientCreationActionAvailable(store, FLOATING_TERMINAL_WORKTREE_ID, 'managed-browser')
  const targetGroupId = groupId ?? store.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const url = store.browserDefaultUrl ?? 'about:blank'

  // Floating browsers follow terminals’ local-only ownership rule.
  store.createBrowserTab(FLOATING_TERMINAL_WORKTREE_ID, url, {
    title,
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

export function floatingWorkspaceTabCreationCommands(
  getState: () => AppState,
  groupId?: string,
  markdownDirectory?: string | null
) {
  return {
    newTerminalWithShell: (shell?: string) => {
      void createFloatingWorkspaceTerminalTab(getState(), shell, groupId)
    },
    newBrowserTab: () => {
      const title = translate(
        'auto.components.floating.terminal.FloatingTerminalPanel.8b14ba6c17',
        'New Browser Tab'
      )
      void createFloatingWorkspaceBrowserTab(getState(), groupId, title).catch((error) => {
        toast.error(error instanceof Error ? error.message : String(error))
      })
    },
    newFileTab: async () => {
      try {
        await createFloatingWorkspaceMarkdownTab(getState(), markdownDirectory, groupId)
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
    openFileTab: async () => {
      try {
        const { activeGroupIdByWorktree, openFile } = getState()
        const targetGroupId = groupId ?? activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
        const document = await window.api.app.pickFloatingMarkdownDocument()
        if (document) {
          openDocumentInFloatingWorkspace(openFile, document, { targetGroupId })
        }
      } catch (error) {
        toast.error(
          extractIpcErrorMessage(
            error,
            translate(
              'components.toastFallbacks.markdownOpenFailed',
              'Failed to open markdown file.'
            )
          )
        )
      }
    }
  }
}
