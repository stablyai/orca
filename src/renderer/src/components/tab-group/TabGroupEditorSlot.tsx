import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  hasEditorFrameFlush,
  hasPendingEditorBufferChange
} from '../editor/save/flush/editor-pending-flush'
import { evictExcessUnattachedMonacoModels } from '../editor/model-lifetime/retention/parked-editor-model-eviction'
import { EditorRevealFlash } from './editor-reveal/EditorRevealFlash'
import { PaneCard } from './panel/PaneCard'

const EditorPanel = lazy(() => import('../editor/EditorPanel'))

// Keep recently visited worktree editors warm for 60s so rapid A<->B switching is 0ms with
// full Monaco find bar, TipTap undo stack, CSV filter/sort, and PDF/image viewport intact.
const HIDDEN_EDITOR_PARK_DELAY_MS = 60_000

function canSafelyParkHiddenEditor(fileId: string): boolean {
  const state = useAppStore.getState()
  // Never unmount a live plugin custom-editor iframe or unflushed/dirty editor without user save.
  if (hasEditorFrameFlush(state, fileId) || hasPendingEditorBufferChange(state, fileId)) {
    return false
  }
  const openFile = state.openFiles.find((file) => file.id === fileId)
  return !openFile?.isDirty
}

type TabGroupEditorSlotProps = {
  activeFileId: string
  activeViewStateId: string
  isVisible: boolean
  isFocused: boolean
  markdownAnnotationsEnabled: boolean
  attachEditorFileDropOwner: (node: HTMLDivElement | null) => void
}

export function TabGroupEditorSlot({
  activeFileId,
  activeViewStateId,
  isVisible,
  isFocused,
  markdownAnnotationsEnabled,
  attachEditorFileDropOwner
}: TabGroupEditorSlotProps): React.JSX.Element | null {
  const t = useTranslate()
  const [parked, setParked] = useState(!isVisible)
  const isActiveFileDirty = useAppStore(
    (s) => s.openFiles.find((file) => file.id === activeFileId)?.isDirty ?? false
  )

  if (isVisible && parked) {
    setParked(false)
  }

  useEffect(() => {
    if (isVisible || parked || isActiveFileDirty) {
      return
    }
    const timer = window.setTimeout(() => {
      if (canSafelyParkHiddenEditor(activeFileId)) {
        setParked(true)
        // Run after React unmounts EditorPanel and detaches its Monaco model.
        window.requestAnimationFrame(() => {
          evictExcessUnattachedMonacoModels()
        })
      }
    }, HIDDEN_EDITOR_PARK_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [activeFileId, isActiveFileDirty, isVisible, parked])

  if (!isVisible && parked) {
    return null
  }

  // Why: capture the drop before Monaco so the file opens as a tab here.
  return (
    <div
      ref={attachEditorFileDropOwner}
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
