import { toast } from 'sonner'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { basename } from '@/lib/path'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { workspaceName } from './text-opened-out-of-view-notice'
import { listUnsavedFileNames } from './unsaved-file-name-list'
import { currentUnsavedText, lastViewUnsavedFiles } from './removal-unsaved-editor-files'

const TOAST_ID = 'kept-worktree-text-only-here'
/** The files the warning named, and whether the user closed it. */
let warned: { fileIds: ReadonlySet<string>; isClosed: boolean } | null = null

/** Text of a kept worktree that no session, copy or server holds goes with this window. */
export function warnOfTextsOnlyInWindow(
  hasCopy: (file: OpenFile, text: string | undefined) => boolean
): void {
  const state = useAppStore.getState()
  const files = textsOnlyInWindow(state).filter(
    (file) => !hasCopy(file, currentUnsavedText(state, file))
  )
  if (files.length === 0) {
    if (warned) {
      warned = null
      toast.dismiss(TOAST_ID)
    }
    return
  }
  const named = warned
  const hasNew = files.some(({ id }) => !named?.fileIds.has(id))
  if (named && !hasNew && (named.isClosed || named.fileIds.size === files.length)) {
    // One that left the warning counts as new when it goes missing again.
    named.fileIds = new Set(files.map(({ id }) => id))
    return
  }
  const warning = { fileIds: new Set(files.map(({ id }) => id)), isClosed: false }
  warned = warning
  toast.warning(
    translate(
      'editor.recoveredText.onlyInWindow',
      'Copy your unsaved text in {{files}} before you close this window',
      { files: listUnsavedFileNames(files.map(({ filePath }) => basename(filePath))) }
    ),
    {
      id: TOAST_ID,
      duration: Number.POSITIVE_INFINITY,
      onDismiss: () => {
        warning.isClosed = true
      },
      action: {
        label: translate('editor.recoveredText.copyText', 'Copy text'),
        onClick: (event) => {
          event.preventDefault()
          void copyTexts(warning.fileIds)
        }
      }
    }
  )
}

function textsOnlyInWindow(state: AppState): OpenFile[] {
  const kept = state.openFiles.filter((file) => {
    const listing = selectDetectedWorktreesByRepo(state)[getRepoIdFromWorktreeId(file.worktreeId)]
    return listing?.keptWorktreeIdsByHost?.[draftHostId(file)]?.includes(file.worktreeId) === true
  })
  // Desktop windows save the text of edit tabs only, browser windows none.
  return lastViewUnsavedFiles(state, new Set(kept.map(({ id }) => id))).filter(
    (file) => file.mode !== 'edit' || isWebClientLocation()
  )
}

function draftHostId({ runtimeEnvironmentId }: OpenFile) {
  return runtimeEnvironmentId
    ? toRuntimeExecutionHostId(runtimeEnvironmentId)
    : LOCAL_EXECUTION_HOST_ID
}

/** All of them at once: one button per file would replace the text copied before. */
async function copyTexts(fileIds: ReadonlySet<string>): Promise<void> {
  const state = useAppStore.getState()
  const texts = state.openFiles.flatMap((file) => {
    const text = fileIds.has(file.id) ? currentUnsavedText(state, file) : undefined
    return text === undefined ? [] : [{ file, text }]
  })
  const [first] = texts
  if (!first) {
    return
  }
  await copyClipboardText({
    text:
      texts.length === 1
        ? first.text
        : texts
            .map(
              ({ file, text }) =>
                `${workspaceName(file.worktreeId, draftHostId(file))}: ${file.relativePath}\n\n${text}`
            )
            .join('\n\n'),
    successMessage: translate('editor.recoveredText.copied', 'Copied'),
    failureMessage: translate('editor.recoveredText.copyFailed', "Couldn't copy the text")
  })
}
