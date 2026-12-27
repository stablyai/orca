import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { useAppStore } from '@/store/index'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { closedUnsavedFilesToastTitle } from '@/lib/editor/unsaved-files/closed-unsaved-files-toast'
import { showWorkspaceOfText } from '@/lib/editor/unsaved-files/reopen-from-notice'
import { listUnsavedFileNames } from '@/lib/editor/unsaved-files/unsaved-file-name-list'
import type { UnsavedCopy } from './web-unsaved-copy-storage'

const NOTICE_MS = 15_000

async function reopen(copy: UnsavedCopy): Promise<void> {
  await useAppStore.getState().openFile(
    {
      filePath: copy.filePath,
      relativePath: copy.relativePath,
      worktreeId: copy.worktreeId,
      language: copy.language,
      mode: 'edit',
      runtimeEnvironmentId: copy.environmentId
    },
    { preview: false }
  )
}

const notStoredText = (): string =>
  translate(
    'components.editor.unsavedCopy.keptOnPage',
    'This browser could not store the text. It is kept only until you close this page.'
  )

/** The kept text and what is typed both stay as they are. */
export function showNotRestoredNotice(): void {
  toast.error(
    translate(
      'components.editor.unsavedCopy.notRestored',
      'The text was not restored. Finish or undo the edit in progress, then try again.'
    )
  )
}

/** The text is safe only while this page is open. */
export function showNotStoredNotice(texts: readonly UnsavedCopy[]): void {
  toast.warning(notStoredText(), {
    id: 'unsaved-copy-not-stored',
    duration: Number.POSITIVE_INFINITY,
    description: listUnsavedFileNames(texts.map(({ filePath }) => basename(filePath)))
  })
}

let warned = false

/** Warns while the user types, once per time the browser stops storing. */
export function noteTextsStored(isStored: boolean, texts: readonly UnsavedCopy[]): void {
  if (isStored) {
    if (warned) {
      toast.dismiss('unsaved-copy-not-stored')
    }
    warned = false
  } else if (!warned && texts.length > 0) {
    warned = true
    showNotStoredNotice(texts)
  }
}

/** Another window closed these files; their texts are offered when they open again. */
export function showKeptTextsNotice(kept: readonly UnsavedCopy[], isStored: boolean): void {
  const byWorkspace = Map.groupBy(kept, ({ worktreeId }) => worktreeId)
  for (const [worktreeId, texts] of byWorkspace) {
    const hostId = toRuntimeExecutionHostId(texts[0]!.environmentId)
    const workspace =
      useAppStore.getState().getKnownWorktreeById(worktreeId, hostId)?.displayName ||
      basename(splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? worktreeId)
    const names = listUnsavedFileNames(texts.map(({ filePath }) => basename(filePath)))
    const place = isStored
      ? translate(
          'components.editor.unsavedCopy.keptInBrowser',
          'The text is kept in this browser and offered when you open the file again.'
        )
      : notStoredText()
    toast.warning(closedUnsavedFilesToastTitle(texts.length, workspace), {
      duration: isStored ? NOTICE_MS : Number.POSITIVE_INFINITY,
      description: `${names}. ${place}`,
      action: {
        label: translate('components.workspace.delete.unsavedEdits.reopen', 'Reopen'),
        onClick: () => {
          showWorkspaceOfText(worktreeId, hostId)
          void (async () => {
            for (const text of texts) {
              await reopen(text)
            }
          })()
        }
      }
    })
  }
}
