import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { AI_VAULT_AGENTS, aiVaultHistoryAgents } from '#shared/ai-vault/contracts/ai-vault-types'
import AiVaultPanel from '../panel/AiVaultPanel'
import type { AiVaultPanelHandle } from '../scope/ai-vault-panel-handle'
import {
  getAgentSessionHistoryBrowseReturnFocus,
  readAgentSessionHistoryModalRequest
} from '../panel/agent-session-history-modal'
import { appStoreActions } from '@/store/actions'

function selectVisibleTabs(state: AppState, chatWorkspaceId: string | null): string {
  const focusedTab = (workspaceId: string | null): string => {
    const groupId = workspaceId ? state.activeGroupIdByWorktree[workspaceId] : undefined
    const groups = workspaceId ? state.groupsByWorktree[workspaceId] : undefined
    return groups?.find((group) => group.id === groupId)?.activeTabId ?? ''
  }
  return [state.activeWorktreeId, focusedTab(state.activeWorktreeId), focusedTab(chatWorkspaceId)]
    .map((part) => part ?? '')
    .join('\n')
}

/** Cmd+J and /resume Session History each mount a fresh panel, apart from the sidebar's. */
export default function AiVaultSessionHistoryDialog(): React.JSX.Element | null {
  const modalData = useAppStoreKey('modalData')
  const [opening, setOpening] = useState({ data: modalData, revision: 0 })
  if (opening.data !== modalData) {
    setOpening({ data: modalData, revision: opening.revision + 1 })
  }
  return <SessionHistoryOpening key={opening.revision} modalData={opening.data} />
}

function SessionHistoryOpening({
  modalData
}: {
  modalData: Record<string, unknown>
}): React.JSX.Element | null {
  const t = useTranslate()
  const isOpeningCurrent = useCallback(() => {
    const current = useAppStore.getState()
    return current.activeModal === 'agent-session-history' && current.modalData === modalData
  }, [modalData])
  const closeModal = useCallback(() => {
    if (isOpeningCurrent()) {
      appStoreActions.closeModal()
    }
  }, [isOpeningCurrent])
  const confirm = useConfirmationDialog()
  const request = readAgentSessionHistoryModalRequest(modalData)
  const resumeRequest = request && 'workspace' in request ? request : null
  const chatWorkspaceId = resumeRequest?.workspace.worktreeId ?? null
  const panelRef = useRef<AiVaultPanelHandle>(null)
  // Why: the slot has no trigger element for the dialog to hand focus back to.
  const [returnFocusTo] = useState(() => {
    const browseFocus = getAgentSessionHistoryBrowseReturnFocus(modalData)
    return browseFocus !== undefined
      ? browseFocus
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
  })
  // Tab changes prove an action opened a destination; failed actions leave this dialog in place.
  const visibleTabs = useAppStore((s) => selectVisibleTabs(s, chatWorkspaceId))
  const [openedOver] = useState(visibleTabs)
  const tabsChanged = visibleTabs !== openedOver
  useEffect(() => {
    if (tabsChanged) {
      closeModal()
    }
  }, [closeModal, tabsChanged])
  if (!request || (!resumeRequest && tabsChanged)) {
    return null
  }
  const enterKey = navigator.userAgent.includes('Mac') ? '⏎' : 'Enter'
  return (
    <Dialog open onOpenChange={(open) => !open && closeModal()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        surface="panel"
        className="flex h-[min(640px,calc(100vh-4rem))] flex-col overflow-hidden sm:max-w-[560px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          panelRef.current?.focusSearch()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // The chat keeps focus unless the user was taken to another tab.
          const current = useAppStore.getState()
          const replaced =
            current.activeModal === 'agent-session-history' && current.modalData !== modalData
          const stayed = selectVisibleTabs(current, chatWorkspaceId) === openedOver
          if (!replaced && stayed && returnFocusTo?.isConnected) {
            returnFocusTo.focus({ preventScroll: true })
          }
        }}
        onEscapeKeyDown={(event) => {
          // Overlay dismissal runs before the search box sees Escape, so clear the search here.
          if (panelRef.current?.clearSearch()) {
            event.preventDefault()
          }
        }}
      >
        <DialogTitle className="sr-only">
          {t('auto.components.right.sidebar.AiVaultPanel.sessionHistory', 'Agent Session History')}
        </DialogTitle>
        <div className="min-h-0 flex-1">
          <AiVaultPanel
            ref={panelRef}
            workspace={resumeRequest?.workspace}
            initialQuery={request.initialQuery}
            initialScope={resumeRequest ? undefined : 'all'}
            confirmAllHosts={!resumeRequest}
            // An agent the filter doesn't list leaves every agent shown rather than none.
            initialAgents={
              resumeRequest?.agent ? aiVaultHistoryAgents(resumeRequest.agent) : AI_VAULT_AGENTS
            }
            onSessionOpened={closeModal}
            isSessionOpenCurrent={resumeRequest ? undefined : isOpeningCurrent}
            resumeHere={
              resumeRequest
                ? {
                    tabId: resumeRequest.chatTabId,
                    workspaceId: resumeRequest.workspace.worktreeId,
                    agent: resumeRequest.agent,
                    alongside: resumeRequest.alongside,
                    dismiss: closeModal,
                    confirm
                  }
                : undefined
            }
            headerAction={
              <DialogClose asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-6"
                  aria-label={t('auto.components.ui.dialog.f26c4baeda', 'Close')}
                >
                  <X className="size-3" />
                </Button>
              </DialogClose>
            }
          />
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-sidebar-border bg-sidebar px-3 py-1.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <ShortcutKeyCombo keys={['↑']} />
            <ShortcutKeyCombo keys={['↓']} />
            {t('sessionHistory.dialog.select', 'Select')}
          </span>
          <span className="inline-flex items-center gap-1">
            <ShortcutKeyCombo keys={[enterKey]} />
            {t('sessionHistory.dialog.open', 'Open')}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
