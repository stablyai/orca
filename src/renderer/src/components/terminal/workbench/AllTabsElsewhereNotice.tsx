import { useEffect } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useMoveBackAction } from '@/app-shell/chrome/window-move-back-action'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  focusWindowByKey,
  isTabWindow,
  splitWindowsElsewhere,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { WorkspaceSplitWindow } from '../../../../../shared/window-ownership/window-claims'

const NONE: readonly WorkspaceSplitWindow[] = []

/** The tab windows holding this workspace's groups, when they hold all of its tabs; null otherwise. */
export function useAllTabsElsewhere(
  worktreeId: string,
  enabled: boolean
): readonly WorkspaceSplitWindow[] | null {
  const snapshot = useWindowOwnershipSnapshot()
  const hostId = useAppStoreFields(['activeWorktreeId', 'activeWorkspaceExecutionHostId'], (s) =>
    enabled && s.activeWorktreeId === worktreeId ? s.activeWorkspaceExecutionHostId : null
  )
  // A tab window only draws groups it holds; "elsewhere" is the workspace's own window's view.
  const windows =
    enabled && !isTabWindow() ? splitWindowsElsewhere(worktreeId, hostId, snapshot) : NONE
  // Why gated: the selector runs on every store change and almost no workspace is split.
  const noTabHere = useAppStoreKey(
    'unifiedTabsByWorktree',
    (unifiedTabsByWorktree) =>
      windows.length > 0 && (unifiedTabsByWorktree[worktreeId]?.length ?? 0) === 0
  )
  return noTabHere ? windows : null
}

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
    <div className="flex flex-col items-center gap-2 text-center" data-testid="all-tabs-elsewhere">
      <p className="text-sm text-muted-foreground">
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
  )
}

/** Shown above the new-tab landing in the workspace's window while tab windows hold every tab. */
export function AllTabsElsewhereNotice({
  windows
}: {
  windows: readonly WorkspaceSplitWindow[]
}): React.JSX.Element | null {
  const snapshot = useWindowOwnershipSnapshot()
  const { movingBack, moveBack } = useMoveBackAction(windows.map((entry) => entry.windowKey))
  const first = windows[0]
  if (!first) {
    return null
  }
  return (
    <AllTabsElsewhereNoticeView
      windowLabel={formatWindowLabel(first.windowKey, snapshot)}
      movingBack={movingBack}
      onShowWindow={() => {
        void focusWindowByKey(first.windowKey)
      }}
      onMoveBack={moveBack}
    />
  )
}

/** The workspace's window with no group left: draw an empty one so the landing and notice show in it. */
export function AllTabsElsewhereSurface({
  worktreeId,
  hasLayout
}: {
  worktreeId: string | null
  hasLayout: boolean
}): null {
  const windows = useAllTabsElsewhere(worktreeId ?? '', worktreeId !== null && !hasLayout)
  const needsGroup = worktreeId !== null && windows !== null
  useEffect(() => {
    if (needsGroup && worktreeId) {
      useAppStore.getState().ensureWorktreeRootGroup(worktreeId, undefined, { freshId: true })
    }
  }, [needsGroup, worktreeId])
  return null
}
