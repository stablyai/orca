import { toast } from 'sonner'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { createUntitledMarkdownFileWithTemplateSelection } from '@/lib/editor/file-operations/create-untitled-markdown'
import { ensureClientCreationActionAllowed } from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { openDocumentInFloatingWorkspace } from '@/components/floating-terminal/workspace/open-document-in-floating-workspace'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

const focusedFloatingGroupId = (): string | undefined =>
  useAppStore.getState().activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]

/** Panel-level creation (empty state and panel shortcuts) lands in the focused floating group. */
export const floatingTerminalCreateActions = {
  createFloatingTerminalTab: (shellOverride?: string): void => {
    const tabId = createBrowserUuid()
    useAppStore
      .getState()
      .createTab(FLOATING_TERMINAL_WORKTREE_ID, focusedFloatingGroupId(), shellOverride, {
        id: tabId
      })
    focusTerminalTabSurface(tabId)
  },
  createFloatingBrowserTab: (): void => {
    if (!ensureClientCreationActionAllowed(FLOATING_TERMINAL_WORKTREE_ID, 'managed-browser')) {
      return
    }
    const state = useAppStore.getState()
    state.createBrowserTab(
      FLOATING_TERMINAL_WORKTREE_ID,
      state.browserDefaultUrl ?? 'about:blank',
      {
        title: translate(
          'auto.components.floating.terminal.FloatingTerminalPanel.8b14ba6c17',
          'New Browser Tab'
        ),
        focusAddressBar: true,
        targetGroupId: focusedFloatingGroupId(),
        browserRuntimeEnvironmentId: null
      }
    )
  },
  createFloatingMarkdownTab: (): void => {
    void (async () => {
      try {
        const targetDir = await window.api.app.getFloatingMarkdownDirectory()
        if (!targetDir) {
          return
        }
        const fileInfo = await createUntitledMarkdownFileWithTemplateSelection(
          targetDir,
          FLOATING_TERMINAL_WORKTREE_ID,
          getConnectionId(FLOATING_TERMINAL_WORKTREE_ID) ?? undefined,
          LOCAL_TARGET
        )
        if (!fileInfo) {
          return
        }
        useAppStore.getState().openFile(fileInfo, {
          preview: false,
          targetGroupId: focusedFloatingGroupId(),
          suppressActiveRuntimeFallback: true
        })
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
    })()
  },
  /** A split's own + passes its group; panel-level opens land in the focused group. */
  openFloatingMarkdownTab: (groupId?: string): void => {
    void (async () => {
      try {
        const document = await window.api.app.pickFloatingMarkdownDocument()
        if (document) {
          openDocumentInFloatingWorkspace(useAppStore.getState().openFile, document, {
            targetGroupId: groupId ?? focusedFloatingGroupId()
          })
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
    })()
  }
}

export type FloatingTerminalCreateActions = typeof floatingTerminalCreateActions
