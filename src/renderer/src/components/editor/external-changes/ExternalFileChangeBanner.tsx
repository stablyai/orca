import React, { useState } from 'react'
import { flushSync } from 'react-dom'
import { TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import { editorTabFileAccess } from '@/lib/files/access/local-file-access'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { useAppStore } from '@/store/index'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import { hasPendingEditorSave } from '../save/queue/editor-save-slots'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { ExternalFileChangeCompareDialog } from './ExternalFileChangeCompareDialog'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import { trackExternalChangeConflictAction } from './editor-external-change-telemetry'
import { attemptEditorFileSave } from '../save/commands/editor-file-save-attempt'
import {
  editorModelDraftHolder,
  editorModelSiblingTabs,
  isEditorBaselineRestampSuperseded,
  isEditorModelDirty,
  noteEditorBaselineWrite,
  setEditorDiskBaseline,
  trackEditorBaselineRestamp
} from '../save/queue/editor-save-disk-precondition'
import { setModelExternalMutation } from '../save/queue/editor-save-rebaseline'
import { notifyEditorFileCacheStale } from '../autosave/editor-autosave'
import {
  flushEditorFrames,
  flushPendingEditorBuffer,
  hasEditorFrameFlush
} from '../save/flush/editor-pending-flush'
import { EXTERNAL_CHANGE_BANNER_FILE_ATTR } from './reload-from-disk/editor-reload-from-disk-feedback'

// External writes preserve unsaved drafts and mark a conflict; expose recovery before a later save can overwrite the newer disk content.

const RELOAD_UNDO_TOAST_DURATION_MS = 8_000

export function reloadTabContentFromDisk(
  file: OpenFile,
  reloadContent: (file: OpenFile) => void
): void {
  const state = useAppStore.getState()
  const liveTab = state.openFiles.find((openFile) => openFile.id === file.id)
  // A clean tab may share a model whose unsaved draft belongs to a sibling.
  const holder = liveTab ? editorModelDraftHolder(state, liveTab) : undefined
  const discardedDraft = state.editorDrafts[holder?.id ?? file.id]
  const discardedDiskSignature = liveTab?.lastKnownDiskSignature
  // Clear every model sibling’s draft before reload because drafts shadow loaded content.
  const siblings = liveTab ? editorModelSiblingTabs(state, liveTab) : [file]
  for (const tab of siblings) {
    noteEditorBaselineWrite(tab.id)
    state.clearEditorDraft(tab.id)
    state.markFileDirty(tab.id, false)
    state.setExternalMutation(tab.id, null)
    reloadContent(tab)
  }
  if (discardedDraft === undefined) {
    return
  }
  // Diff reloads destroy model undo history; retain recovery in this toast.
  toast(
    translate('auto.components.editor.ExternalFileChangeBanner.5c02de9b31', 'Reloaded from disk'),
    {
      description: file.relativePath,
      duration: RELOAD_UNDO_TOAST_DURATION_MS,
      action: {
        label: translate('auto.components.editor.ExternalFileChangeBanner.d1e830fa22', 'Undo'),
        onClick: () => {
          const current = useAppStore.getState()
          const liveFile = current.openFiles.find((openFile) => openFile.id === file.id)
          // Undo only for live, clean model siblings, including tabs added since reload. isDirty proves newer work; content sync also populates drafts for clean tabs.
          const modelTabs = liveFile ? editorModelSiblingTabs(current, liveFile) : []
          if (!liveFile || modelTabs.some((tab) => tab.isDirty)) {
            return
          }
          // Tabs that left the model now own independent text and must remain untouched.
          const liveSiblings = modelTabs.filter((tab) =>
            siblings.some((reloaded) => reloaded.id === tab.id)
          )
          if (discardedDiskSignature !== undefined) {
            // Restore the old disk signature so restart scans preserve the conflict alongside the recovered draft.
            setEditorDiskBaseline(current, file.id, discardedDiskSignature)
          }
          for (const tab of liveSiblings) {
            current.setEditorDraft(tab.id, discardedDraft)
            current.markFileDirty(tab.id, true)
            // Restored edits still differ from disk, so restore the conflict and autosave suspension too.
            current.setExternalMutation(tab.id, 'changed')
          }
          trackExternalChangeConflictAction(file, 'undo_reload')
        }
      }
    }
  )
}

export function keepTabEditsOverExternalChange(file: OpenFile): void {
  const state = useAppStore.getState()
  const target = getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)
  if (!target) {
    return
  }
  setModelExternalMutation(state, file.id, null)
  const currentTab = (): OpenFile | undefined => {
    const tab = useAppStore.getState().openFiles.find((view) => view.id === file.id)
    return tab?.externalMutation || isEditorBaselineRestampSuperseded(file.id, restamp)
      ? undefined
      : tab
  }
  // Track the read so an immediate save compares against the disk the user chose to overwrite.
  const restamp: Promise<void> = readRuntimeFileContent({
    target,
    filePath: file.filePath,
    relativePath: file.relativePath,
    worktreeId: file.worktreeId,
    connectionId: getConnectionIdForFile(file.worktreeId, file.filePath) ?? undefined,
    expectedExternalSshTargetId: file.externalSshTargetId,
    access: editorTabFileAccess(state, file),
    terminalArtifactGrantId: file.terminalArtifactGrantId,
    notebookLimit: true
  })
    .then(async (result) => {
      if (!currentTab()) {
        return
      }
      if (result.isBinary) {
        useAppStore.getState().setExternalMutation(file.id, 'changed')
        return
      }
      // Publishing disk text before a frame hands over its input can discard that input.
      const beforeFlush = useAppStore.getState()
      if (hasEditorFrameFlush(beforeFlush, file.id)) {
        const flushed = await flushEditorFrames(beforeFlush, file.id)
        if (!currentTab()) {
          return
        }
        if (!flushed) {
          useAppStore.getState().setExternalMutation(file.id, 'changed')
          return
        }
      }
      flushPendingEditorBuffer(useAppStore.getState(), file.id)
      const current = useAppStore.getState()
      const live = currentTab()
      if (!live) {
        return
      }
      const moved = setEditorDiskBaseline(
        current,
        file.id,
        getDiskBaselineSignature(result.content)
      )
      if (!isEditorModelDirty(current, live)) {
        for (const tab of moved) {
          if (current.editorDrafts[tab.id] === undefined) {
            notifyEditorFileCacheStale(tab.id)
          }
        }
        return
      }

      // Commit the comparison text before an undo or queued save can see the new signature alone.
      flushSync(() => {
        for (const tab of editorModelSiblingTabs(current, live)) {
          notifyEditorFileCacheStale(tab.id, result.content)
        }
      })
      const latest = useAppStore.getState()
      const view = currentTab()
      if (!view) {
        return
      }
      // Save checks for further frame input, applies transformations and rechecks the disk.
      const holder = editorModelDraftHolder(latest, view)
      const draft = holder && latest.editorDrafts[holder.id]
      if (
        draft === result.content &&
        !hasEditorFrameFlush(latest, view.id) &&
        !hasPendingEditorSave(editorBufferIdOfView(latest, view.id))
      ) {
        latest.markFileDirty(view.id, false)
      }
    })
    .catch(() => {
      // A failed read or rejected pending edit leaves the original conflict unresolved.
      if (currentTab()?.isDirty) {
        useAppStore.getState().setExternalMutation(file.id, 'changed')
      }
    })
  for (const tab of editorModelSiblingTabs(state, file)) {
    trackEditorBaselineRestamp(tab.id, restamp)
  }
}

/** The banner's Overwrite: the one explicit consent to replace the newer disk content. */
export function overwriteDiskWithTabEdits(file: OpenFile): Promise<boolean> {
  const state = useAppStore.getState()
  const live = state.openFiles.find((openFile) => openFile.id === file.id)
  // Find the model’s draft holder, which may be another tab; without one there is nothing to overwrite.
  const holder = live ? editorModelDraftHolder(state, live) : undefined
  return holder
    ? attemptEditorFileSave({ fileId: holder.id, overwrite: true })
    : Promise.resolve(false)
}

export function ExternalFileChangeBanner({
  file,
  currentContent,
  reloadContent,
  binary = false,
  readOnly = false
}: {
  file: OpenFile
  /** The tab's live buffer (draft if dirty) — what "Keep My Edits" keeps. */
  currentContent: string
  /** Refetch file content for edit tabs or diff content for unstaged tabs. */
  reloadContent: (file: OpenFile) => void
  /** A binary custom editor's tab: its edits can't be compared or kept as text. */
  binary?: boolean
  /** Read-only diff surfaces (such as unstaged symlinks) must not overwrite or keep drafts over disk. */
  readOnly?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [compareOpen, setCompareOpen] = useState(false)
  // A sibling of this code model may own its unsaved text.
  const isModelDirty = useAppStore((state) => {
    const live = state.openFiles.find((openFile) => openFile.id === file.id)
    return live ? isEditorModelDirty(state, live) : file.isDirty
  })
  const modelDraft = useAppStore((state) => {
    const live = state.openFiles.find((openFile) => openFile.id === file.id)
    const holder = live ? editorModelDraftHolder(state, live) : undefined
    return holder ? state.editorDrafts[holder.id] : undefined
  })

  const handleReload = (): void => {
    trackExternalChangeConflictAction(file, 'reload')
    reloadTabContentFromDisk(file, reloadContent)
  }
  const handleKeepEdits = (): void => {
    trackExternalChangeConflictAction(file, 'keep')
    keepTabEditsOverExternalChange(file)
  }
  const handleOverwrite = (): void => {
    void (binary
      ? attemptEditorFileSave({ fileId: file.id, overwrite: true })
      : overwriteDiskWithTabEdits(file))
  }
  const handleCompare = (): void => {
    trackExternalChangeConflictAction(file, 'compare')
    setCompareOpen(true)
  }

  return (
    // Focus target for Reload from Disk when this conflict is already showing; never a button.
    <div
      tabIndex={-1}
      {...{ [EXTERNAL_CHANGE_BANNER_FILE_ATTR]: file.id }}
      className="outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {/* Announce asynchronous external-write conflicts to screen readers. */}
      <div role="alert" className="border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <TriangleAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            {/* Wrap the overwrite warning so truncation cannot hide it. */}
            <span className="min-w-0 font-medium text-foreground">
              {t(
                'auto.components.editor.ExternalFileChangeBanner.7c41e90d12',
                'This file changed on disk while you have unsaved edits. Overwrite replaces the newer disk content.'
              )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {binary || readOnly ? null : (
              <Button type="button" size="xs" variant="outline" onClick={handleCompare}>
                {t('auto.components.editor.ExternalFileChangeBanner.90b2ce7d43', 'Compare')}
              </Button>
            )}
            <Button type="button" size="xs" variant="outline" onClick={handleReload}>
              {t('auto.components.editor.ExternalFileChangeBanner.3fa2b8d417', 'Reload from Disk')}
            </Button>
            {/* Only unsaved model edits on writable surfaces can overwrite newer disk content. */}
            {!readOnly && (binary ? file.isDirty : isModelDirty) && (
              <Button type="button" size="xs" variant="outline" onClick={handleOverwrite}>
                {t('auto.components.editor.ExternalFileChangeBanner.overwrite', 'Overwrite')}
              </Button>
            )}
            {binary || readOnly ? null : (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={handleKeepEdits}
                title={t(
                  'auto.components.editor.ExternalFileChangeBanner.keepHint',
                  'Keeps your version. Your next save replaces the version on disk.'
                )}
              >
                {t('auto.components.editor.ExternalFileChangeBanner.a95d02c644', 'Keep My Edits')}
              </Button>
            )}
          </div>
        </div>
        {compareOpen && (
          <ExternalFileChangeCompareDialog
            file={file}
            currentContent={modelDraft ?? currentContent}
            open={compareOpen}
            onOpenChange={setCompareOpen}
            onReload={handleReload}
            onKeepEdits={handleKeepEdits}
          />
        )}
      </div>
    </div>
  )
}
