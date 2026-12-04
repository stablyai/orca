import { useCallback } from 'react'
import { toast } from 'sonner'
import { resolveGroupTabFromVisibleId } from '@/components/tab-group/workspace-model/tab-group-visible-id'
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
import type { FloatingWorkspaceChromeModel } from './use-floating-workspace-chrome-model'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'
import type { FloatingTerminalPanelStoreState } from '../state/use-floating-terminal-panel-store-state'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

type FloatingTerminalCreateActionsInput = Pick<
  FloatingTerminalPanelStoreState,
  | 'activateTab'
  | 'setActiveTab'
  | 'createTab'
  | 'createBrowserTab'
  | 'browserDefaultUrl'
  | 'openFile'
> &
  Pick<FloatingWorkspaceChromeModel, 'activeGroup' | 'groupTabs'> &
  Pick<FloatingTerminalPanelLocalState, 'markdownCwd'>

/** Create floating surfaces using the existing document and browser open routes. */
export function useFloatingTerminalCreateActions({
  activateTab,
  setActiveTab,
  createTab,
  createBrowserTab,
  browserDefaultUrl,
  openFile,
  activeGroup,
  groupTabs,
  markdownCwd
}: FloatingTerminalCreateActionsInput) {
  const activateFloatingItem = useCallback(
    (visibleId: string) => {
      const item = resolveGroupTabFromVisibleId(groupTabs, visibleId)
      if (!item) {
        return
      }
      activateTab(item.id)
      if (item.contentType === 'terminal') {
        setActiveTab(item.entityId)
        focusTerminalTabSurface(item.entityId)
      } else if (item.contentType === 'browser') {
        const workspace = Object.values(useAppStore.getState().browserTabsByWorktree)
          .flat()
          .find((tab) => tab.id === item.entityId)
        if (workspace?.activePageId && window.api?.browser) {
          void window.api.browser.notifyActiveTabChanged({ browserPageId: workspace.activePageId })
        }
      }
    },
    [activateTab, groupTabs, setActiveTab]
  )

  const createFloatingTerminalTab = useCallback(
    (shellOverride?: string) => {
      const tabId = createBrowserUuid()
      createTab(FLOATING_TERMINAL_WORKTREE_ID, activeGroup?.id, shellOverride, { id: tabId })
      focusTerminalTabSurface(tabId)
    },
    [activeGroup, createTab]
  )

  const createFloatingBrowserTab = useCallback(() => {
    if (!ensureClientCreationActionAllowed(FLOATING_TERMINAL_WORKTREE_ID, 'managed-browser')) {
      return
    }
    const url = browserDefaultUrl ?? 'about:blank'
    createBrowserTab(FLOATING_TERMINAL_WORKTREE_ID, url, {
      title: translate(
        'auto.components.floating.terminal.FloatingTerminalPanel.8b14ba6c17',
        'New Browser Tab'
      ),
      focusAddressBar: true,
      targetGroupId: activeGroup?.id,
      browserRuntimeEnvironmentId: null
    })
  }, [activeGroup, browserDefaultUrl, createBrowserTab])

  const createFloatingMarkdownTab = useCallback(() => {
    void (async () => {
      try {
        const targetDir = markdownCwd ?? (await window.api.app.getFloatingMarkdownDirectory())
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
        openFile(fileInfo, {
          preview: false,
          targetGroupId: activeGroup?.id,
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
  }, [activeGroup, markdownCwd, openFile])

  const openFloatingMarkdownTab = useCallback(() => {
    void (async () => {
      try {
        const document = await window.api.app.pickFloatingMarkdownDocument()
        if (!document) {
          return
        }
        openDocumentInFloatingWorkspace(openFile, document, {
          targetGroupId: activeGroup?.id
        })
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
  }, [activeGroup, openFile])

  return {
    activateFloatingItem,
    createFloatingTerminalTab,
    createFloatingBrowserTab,
    createFloatingMarkdownTab,
    openFloatingMarkdownTab
  }
}

export type FloatingTerminalCreateActions = ReturnType<typeof useFloatingTerminalCreateActions>
