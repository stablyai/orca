import { useRef, useState } from 'react'
import { AppWindow, ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  focusWindowByKey,
  releaseWindowItem,
  splitWindowsOfWorkspace,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export function AllTabsElsewhereNoticeView({
  windowLabel,
  movingBack,
  onShowWindow,
  onMoveBack
}: {
  windowLabel: string
  movingBack: boolean
  onShowWindow: () => void
  onMoveBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className="absolute inset-0 z-10 flex items-center justify-center bg-background"
      data-testid="all-tabs-elsewhere"
    >
      <div className="flex max-w-xs flex-col items-center gap-3 text-center">
        <AppWindow className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-sm text-foreground">
          {t('window.split.allTabsElsewhere', 'All tabs are in other windows')}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onShowWindow}>
            {t('window.tabHeader.showWindow', 'Show {{window}}', { window: windowLabel })}
          </Button>
          <Button variant="ghost" size="sm" disabled={movingBack} onClick={onMoveBack}>
            <ArrowLeft className="size-3.5" aria-hidden />
            {t('window.workspaceHeader.moveBack', 'Move back')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** The workspace's own window when every one of its groups is held by tab windows. */
export function AllTabsElsewhereNotice({
  worktreeId,
  executionHostId
}: {
  worktreeId: string | null
  executionHostId: ExecutionHostId | null
}): React.JSX.Element | null {
  const snapshot = useWindowOwnershipSnapshot()
  const splitWindows = worktreeId
    ? splitWindowsOfWorkspace(worktreeId, executionHostId, snapshot)
    : []
  const hasSplit = splitWindows.length > 0
  // Why gated: the selector runs on every store change and almost no workspace is split.
  const showsNoTab = useAppStore(
    (state) =>
      hasSplit &&
      worktreeId !== null &&
      (state.unifiedTabsByWorktree[worktreeId]?.length ?? 0) === 0
  )
  const [movingBack, setMovingBack] = useState(false)
  const movingBackRef = useRef(false)

  const moveBack = (windowKeys: readonly string[]): void => {
    if (movingBackRef.current) {
      return
    }
    movingBackRef.current = true
    setMovingBack(true)
    void (async () => {
      // One transfer per workspace at a time, so release the windows in turn.
      for (const windowKey of windowKeys) {
        await releaseWindowItem(windowKey).catch((error: unknown) => {
          console.warn('[ownership] Move back failed:', error)
        })
      }
    })().finally(() => {
      movingBackRef.current = false
      setMovingBack(false)
    })
  }

  const first = splitWindows[0]
  if (!showsNoTab || !first) {
    return null
  }
  return (
    <AllTabsElsewhereNoticeView
      windowLabel={formatWindowLabel(first.windowKey, snapshot)}
      movingBack={movingBack}
      onShowWindow={() => {
        void focusWindowByKey(first.windowKey)
      }}
      onMoveBack={() => moveBack(splitWindows.map((entry) => entry.windowKey))}
    />
  )
}
