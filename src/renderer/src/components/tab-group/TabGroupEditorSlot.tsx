import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { disposeParkedEditorModels } from '../editor/model-lifetime/retention/parked-editor-model-disposal'
import {
  EDITOR_PARK_SCOPE_ATTR,
  hasActiveDiffCommentDraft,
  useHasActiveDiffCommentDraft
} from '../diff-comments/active-diff-comment-drafts'
import { isCodeViewTab } from '../editor/save/queue/editor-save-disk-precondition'
import {
  hasEditorFrameFlush,
  hasPendingEditorBufferChange
} from '../editor/save/flush/editor-pending-flush'
import { EditorRevealFlash } from './editor-reveal/EditorRevealFlash'
import { PaneCard } from './panel/PaneCard'
import { useUnparkedEditorSlotPresence } from '../terminal/workbench/unparked-editor-slot-presence'

const EditorPanel = lazy(() => import('../editor/EditorPanel'))

// Park Monaco code/diff editors quickly (15s) to free renderer memory while keeping rapid A<->B switching warm.
const HIDDEN_EDITOR_PARK_DELAY_MS = 15_000
// Keep stateful rich editors (TipTap undo stack, CSV selection/viewport) warm for the full 60s window.
const STATEFUL_HIDDEN_EDITOR_PARK_DELAY_MS = 60_000

function canSafelyParkHiddenEditor(
  fileId: string,
  viewStateId: string,
  slotNode: HTMLDivElement | null
): boolean {
  if (slotNode?.querySelector('[data-pdf-find-open]')) {
    return false
  }
  const state = useAppStore.getState()
  // Never unmount a live plugin custom-editor iframe, unsent review comment draft, or unflushed/dirty editor.
  if (
    hasActiveDiffCommentDraft(viewStateId) ||
    hasEditorFrameFlush(state, fileId) ||
    hasPendingEditorBufferChange(state, fileId)
  ) {
    return false
  }
  const openFile = firstOpenFileById(state.openFiles, fileId)
  return !openFile?.isDirty
}

type TabGroupEditorSlotProps = {
  worktreeId: string
  activeFileId: string
  activeViewStateId: string
  isVisible: boolean
  isFocused: boolean
  markdownAnnotationsEnabled: boolean
  attachEditorFileDropOwner: (node: HTMLDivElement | null) => void
}

export function TabGroupEditorSlot({
  worktreeId,
  activeFileId,
  activeViewStateId,
  isVisible,
  isFocused,
  markdownAnnotationsEnabled,
  attachEditorFileDropOwner
}: TabGroupEditorSlotProps): React.JSX.Element | null {
  const t = useTranslate()
  const [parked, setParked] = useState(!isVisible)
  // Keep split-layout release blocked until parked Monaco model disposal settles on the next tick.
  const [disposalSettled, setDisposalSettled] = useState(!isVisible)
  const hasMountedEditorRef = useRef(isVisible)
  const slotNodeRef = useRef<HTMLDivElement | null>(null)
  const attachSlotNode = useCallback(
    (node: HTMLDivElement | null) => {
      slotNodeRef.current = node
      attachEditorFileDropOwner(node)
    },
    [attachEditorFileDropOwner]
  )
  const shouldTrackParking = !isVisible && !parked
  const hasDiffCommentDraft = useHasActiveDiffCommentDraft(
    shouldTrackParking ? activeViewStateId : null
  )
  const parkPolicy = useAppStoreFieldsWhen(
    shouldTrackParking,
    ['openFiles', 'editorViewMode', 'markdownViewMode', 'settings'],
    (state) => {
      const openFile = firstOpenFileById(state.openFiles, activeFileId)
      if (!openFile) {
        return 'clean-fast' as const
      }
      if (openFile.isDirty) {
        return 'dirty' as const
      }
      // Park Monaco code/diff editors and clean PDFs quickly (15s); keep stateful rich/PR/preview tabs warm for 60s.
      const isFastParkView =
        openFile.mode === 'diff' ||
        (openFile.mode === 'edit' &&
          (state.editorViewMode?.[openFile.id] === 'changes' ||
            isCodeViewTab(state, openFile) ||
            /\.pdf$/i.test(openFile.filePath)))
      return isFastParkView ? ('clean-fast' as const) : ('clean-stateful' as const)
    },
    'inactive' as const
  )

  if (isVisible && (parked || disposalSettled)) {
    if (parked) {
      setParked(false)
    }
    if (disposalSettled) {
      setDisposalSettled(false)
    }
  }

  useUnparkedEditorSlotPresence(worktreeId, isVisible || !parked || !disposalSettled)

  useEffect(() => {
    if (!parked) {
      hasMountedEditorRef.current = true
    }
  }, [parked])

  useEffect(() => {
    if (
      isVisible ||
      parked ||
      parkPolicy === 'inactive' ||
      parkPolicy === 'dirty' ||
      hasDiffCommentDraft
    ) {
      return
    }
    const hasOpenFindWidget = Boolean(slotNodeRef.current?.querySelector('.find-widget.visible'))
    const delayMs =
      parkPolicy === 'clean-stateful' || hasOpenFindWidget
        ? STATEFUL_HIDDEN_EDITOR_PARK_DELAY_MS
        : HIDDEN_EDITOR_PARK_DELAY_MS
    const timer = window.setTimeout(() => {
      if (canSafelyParkHiddenEditor(activeFileId, activeViewStateId, slotNodeRef.current)) {
        setParked(true)
      }
    }, delayMs)
    return () => {
      window.clearTimeout(timer)
    }
  }, [activeFileId, activeViewStateId, hasDiffCommentDraft, isVisible, parkPolicy, parked])

  useEffect(() => {
    if (isVisible || !parked) {
      return
    }
    if (!hasMountedEditorRef.current) {
      setDisposalSettled(true)
      return
    }
    // Defer until after MonacoEditor's unmount detaches its model; cancel if revealed first.
    const timer = window.setTimeout(() => {
      disposeParkedEditorModels(activeFileId)
      setDisposalSettled(true)
    }, 0)
    return () => {
      window.clearTimeout(timer)
    }
  }, [activeFileId, isVisible, parked])

  if (!isVisible && parked) {
    return null
  }

  // Why: capture the drop before Monaco so the file opens as a tab here.
  return (
    <div
      ref={attachSlotNode}
      {...{ [EDITOR_PARK_SCOPE_ATTR]: activeViewStateId }}
      className={isVisible ? 'absolute inset-0 flex min-h-0 min-w-0' : 'hidden'}
    >
      <PaneCard surfaceClassName="bg-editor-surface">
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              {t('auto.components.tab.group.TabGroupPanel.814fb04c43', 'Loading editor...')}
            </div>
          }
        >
          <EditorPanel
            activeFileId={activeFileId}
            activeViewStateId={activeViewStateId}
            isVisible={isVisible}
            isCmdSaveOwner={isFocused}
            markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          />
        </Suspense>
        <EditorRevealFlash viewStateId={activeViewStateId} />
      </PaneCard>
    </div>
  )
}
