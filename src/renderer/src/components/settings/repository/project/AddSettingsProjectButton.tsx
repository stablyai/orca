import { Suspense, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { AddProjectMenu } from '@/components/sidebar/project-admission/menu/AddProjectMenu'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

const AddRepoDialog = lazyWithRetry(
  () => import('@/components/sidebar/project-admission/dialog/AddRepoDialog'),
  { reloadKey: 'settings-add-project' }
)

export function AddSettingsProjectButton({
  defaultHostId
}: {
  defaultHostId?: ExecutionHostId
}): React.JSX.Element {
  const t = useTranslate()
  const trigger = useRef<HTMLButtonElement>(null)
  const [entryRequest, setEntryRequest] = useState<AddRepoDialogEntryRequest | null>(null)
  const latestMenu = useRef(0)
  const [menuId, setMenuId] = useState(0)

  // A picker or refresh can finish after leaving the overview or starting another add.
  function isCurrent(): boolean {
    return trigger.current !== null && latestMenu.current === menuId
  }

  function showProject(repoId: string, hostId?: ExecutionHostId): void {
    if (!isCurrent()) {
      return
    }
    appStoreActions.setSettingsSearchQuery('')
    appStoreActions.openSettingsTarget({ pane: 'repo', repoId, hostId })
  }

  function restoreFocus(event: Event): void {
    event.preventDefault()
    if (isCurrent()) {
      trigger.current?.focus({ preventScroll: true })
    }
  }

  return (
    <>
      <AddProjectMenu
        align="end"
        defaultHostId={defaultHostId}
        onOpenChange={(open) => {
          if (open) {
            setMenuId(++latestMenu.current)
          }
        }}
        onOpenEntryRequest={(request) => {
          if (isCurrent()) {
            setEntryRequest(request)
          }
        }}
      >
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          size="sm"
          disabled={entryRequest !== null}
        >
          <Plus />
          {t('auto.components.sidebar.SidebarHeader.addProject', 'Add project')}
        </Button>
      </AddProjectMenu>
      {entryRequest && (
        <Suspense fallback={null}>
          <AddRepoDialog
            hosted={{
              open: true,
              entryRequest,
              onOpenChange: (open) => {
                if (!open && isCurrent()) {
                  setEntryRequest(null)
                }
              },
              onProjectAdded: showProject,
              includeFolders: true,
              onCloseAutoFocus: restoreFocus
            }}
          />
        </Suspense>
      )}
    </>
  )
}
