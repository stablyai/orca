import { useMemo, useState } from 'react'
import { WorkspaceComboboxList } from '@/components/automations/authoring/WorkspaceCombobox'
import { sharedWorkspaceNames } from '@/components/automations/authoring/automation-picker-search'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import {
  currentWindowKey,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  moveTabToWorkspace,
  workspaceTabCanLeave
} from '@/lib/workspace/tab-moves/move-tab-to-workspace'
import { listTabMoveTargets } from '@/lib/workspace/tab-moves/tab-move-targets'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export type MoveTabToWorkspaceModalData = { worktreeId: string; tabId: string }

function moveTo(worktreeId: string, tabId: string, workspaceKey: string): void {
  // Tabs only go to workspaces on their own host.
  const hostId = workspaceTabCanLeave(worktreeId, tabId)?.hostId
  appStoreActions.closeModal()
  if (hostId) {
    const inOtherWindow = ownerWindowKeyOfWorkspace(workspaceKey, hostId) !== currentWindowKey()
    void moveTabToWorkspace(worktreeId, tabId, { hostId, workspaceKey }, inOtherWindow)
  }
}

export default function MoveTabToWorkspaceDialog(): React.JSX.Element {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tab menu is the only opener of 'move-tab-to-workspace'.
  const { worktreeId, tabId } = modalData as MoveTabToWorkspaceModalData
  const [targets] = useState(() => listTabMoveTargets(worktreeId, tabId))
  const sharedNames = useMemo(() => sharedWorkspaceNames(targets), [targets])
  return (
    <Dialog open onOpenChange={(open) => !open && appStoreActions.closeModal()}>
      <DialogContent size="list" showCloseButton>
        <DialogHeader>
          <DialogTitle>{t('tabMove.title', 'Move Tab to Workspace')}</DialogTitle>
          <DialogDescription>
            {t('tabMove.description', 'Choose a workspace on the same host.')}
          </DialogDescription>
        </DialogHeader>
        <div className="overflow-hidden rounded-md border">
          <WorkspaceComboboxList
            worktrees={targets}
            sharedNames={sharedNames}
            onSelect={(workspaceKey) => moveTo(worktreeId, tabId, workspaceKey)}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}
