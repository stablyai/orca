import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useModalReturnFocus } from '@/lib/pane-manager/pane-focus/useModalReturnFocus'
import { LandingChooser } from './SplitPaneLanding'

/** The split chooser as a dialog: each pick opens as a new tab in the group the shortcut came from. */
export default function NewTabChooserDialog(): React.JSX.Element {
  const t = useTranslate()
  const target = useAppStoreFields(['activeModal', 'modalData'], (s) =>
    s.activeModal === 'new-tab-chooser' ? s.modalData : null
  )
  const worktreeId = typeof target?.worktreeId === 'string' ? target.worktreeId : null
  const groupId = typeof target?.groupId === 'string' ? target.groupId : null
  const visible = worktreeId !== null && groupId !== null
  const { captureReturnFocus, skipReturnFocus } = useModalReturnFocus(visible, {
    preferCapturedElement: true
  })

  return (
    <Dialog open={visible} onOpenChange={(open) => !open && appStoreActions.closeModal()}>
      <DialogContent
        size="flush"
        showCloseButton={false}
        aria-describedby={undefined}
        className="top-[20%] translate-y-0 sm:max-w-[404px]"
        onOpenAutoFocus={captureReturnFocus}
        // Why: useModalReturnFocus restores the opener on dismiss; a pick leaves focus to the new tab.
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DialogTitle className="sr-only">
          {t('components.tabGroup.newTabChooser.title', 'New tab')}
        </DialogTitle>
        {worktreeId && groupId ? (
          <NewTabChooserBody
            worktreeId={worktreeId}
            groupId={groupId}
            onPicked={() => {
              // A delayed file pick must not dismiss a newer modal.
              if (useAppStore.getState().modalData !== target) {
                return
              }
              skipReturnFocus()
              appStoreActions.closeModal()
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function NewTabChooserBody({
  worktreeId,
  groupId,
  onPicked
}: {
  worktreeId: string
  groupId: string
  onPicked: () => void
}): React.JSX.Element {
  // Why: picks land asynchronously and some surface a tab in another group, so any group's active tab moving means one landed.
  const activeTabs = useAppStoreFields(['activeWorktreeId', 'groupsByWorktree'], (s) =>
    s.activeWorktreeId === worktreeId
      ? (s.groupsByWorktree[worktreeId] ?? []).map((group) => group.activeTabId).join('\n')
      : null
  )
  const openedWithRef = useRef(activeTabs)
  useEffect(() => {
    if (activeTabs !== openedWithRef.current) {
      onPicked()
    }
  }, [activeTabs, onPicked])

  return (
    <div className="p-3">
      <LandingChooser
        worktreeId={worktreeId}
        groupId={groupId}
        autoFocus={false}
        requireEmptyGroup={false}
        onPicked={onPicked}
      />
    </div>
  )
}
