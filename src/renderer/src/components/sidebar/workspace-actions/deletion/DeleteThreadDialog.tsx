import { useMemo, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { Button } from '@/components/ui/button'
import { ConfirmationDontAskAgain } from '@/components/dismiss/confirmation/ConfirmationDialogSurface'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import { useTranslate } from '@/i18n/use-translate'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { showOpenFailureToast } from '../open/worktree-open-failure-toast'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { deleteThreadWorkspaces, type ThreadDeleteModalData } from './thread-workspace-delete'
import {
  useNativeChatComposerDraftsLoaded,
  useRemovalLostTextLines
} from './use-removal-lost-texts'

async function showFiles(path: string): Promise<void> {
  const result = await window.api.shell
    .openInFileManager(path, LOCAL_EXECUTION_HOST_ID)
    .catch(() => ({ ok: false, reason: 'launch-failed' }) as const)
  if (!result.ok) {
    showOpenFailureToast(result, false)
  }
}

export default function DeleteThreadDialog(): React.JSX.Element {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const [dontAskAgain, setDontAskAgain] = useState(false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: requestThreadDelete is the only opener of 'delete-thread'.
  const {
    targets,
    name,
    keptFolders,
    keepsFilesOn,
    allowSkipConfirm: allowSkipModal
  } = modalData as ThreadDeleteModalData
  const count = targets.length
  const allowSkipConfirm = count === 1 && allowSkipModal !== false
  const purgeTargets = useMemo(
    () =>
      targets.map(({ folderWorkspaceId, executionHostId }) => ({
        id: folderWorkspaceKey(folderWorkspaceId),
        hostId: executionHostId
      })),
    [targets]
  )
  const draftsLoaded = useNativeChatComposerDraftsLoaded()
  const lostTextLines = useRemovalLostTextLines(purgeTargets, undefined, undefined, {
    includeSavedTerminals: false
  })
  const hosts = keepsFilesOn
    .map((hostId) => selectExecutionHostDisplayLabel(useAppStore.getState(), hostId))
    .join(', ')
  const description = [
    draftsLoaded
      ? t('threads.deleteWorkspace', 'Closes tabs and stops running tasks. Saved sessions stay.')
      : t(
          'threads.deleteWorkspaceUnknownDrafts',
          'Closes tabs, stops running tasks, and discards unsent messages. Saved sessions stay.'
        ),
    keptFolders.length > 0 && t('threads.filesKept', 'Files are kept.'),
    hosts && t('threads.filesStayOnHost', 'Files on {{hosts}} are kept.', { hosts })
  ]
    .filter(Boolean)
    .join(' ')
  const confirm = (): void => {
    if (allowSkipConfirm && dontAskAgain) {
      persistConfirmationSkipPreference('skipDeleteThreadConfirm')
    }
    appStoreActions.closeModal()
    void deleteThreadWorkspaces(targets)
  }
  return (
    <Dialog open onOpenChange={(open) => !open && appStoreActions.closeModal()}>
      <DialogContent size="confirm" scrollable initialFocus="cancel">
        <DialogHeader>
          <DialogTitle className="break-words">
            {count > 1
              ? t('threads.deleteCountTitle', 'Delete {{count}} threads?', { count })
              : t('threads.deleteTitle', 'Delete thread “{{title}}”?', { title: name })}
          </DialogTitle>
          <DialogDescription className="break-words">
            {description}
            {count === 1 && keptFolders.length > 0 ? (
              <>
                {' '}
                <Button
                  variant="link-quiet"
                  size="inlineInherit"
                  onClick={() => void showFiles(keptFolders[0].path)}
                >
                  {t('threads.showFiles', 'Show files')}
                </Button>
              </>
            ) : null}
          </DialogDescription>
          {lostTextLines.map((line) => (
            <p key={line} className="text-[13px] font-medium wrap-anywhere text-foreground">
              {line}
            </p>
          ))}
        </DialogHeader>
        {count > 1 && keptFolders.length > 0 ? (
          <ul className="text-[13px]">
            {keptFolders.map(({ name: folderName, path }) => (
              <li key={path} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">{folderName}</span>
                <Button variant="ghost" size="sm" onClick={() => void showFiles(path)}>
                  {t('threads.showFiles', 'Show files')}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <DialogFooter
          start={
            allowSkipConfirm ? (
              <ConfirmationDontAskAgain checked={dontAskAgain} onCheckedChange={setDontAskAgain} />
            ) : null
          }
        >
          <DialogCancel />
          <Button variant="destructive" size="sm" onClick={confirm}>
            {count > 1
              ? t('threads.deleteCount', 'Delete {{count}} threads', { count })
              : t('common.delete', 'Delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
