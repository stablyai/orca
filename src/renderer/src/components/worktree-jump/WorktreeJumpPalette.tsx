import { useEffect, useMemo, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createWorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import {
  hasPendingCmdJRowIndexJump,
  peekPendingCmdJEarlyGestures
} from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { PALETTE_CLOSE_LINGER_MS } from './worktree-jump-palette-model'
import { WorktreeJumpPaletteSurface } from './worktree-jump-palette-surface'
import { useWorktreeJumpPaletteController } from './use-worktree-jump-palette-controller'
import { useResultsReadyAfterOpeningPaint } from './state/use-results-ready-after-opening-paint'

export default function WorktreeJumpPalette(): React.JSX.Element | null {
  const visible = useAppStoreKey('activeModal', (activeModal) => activeModal === 'worktree-palette')
  const [lingering, setLingering] = useState(visible)
  useEffect(() => {
    if (visible) {
      setLingering(true)
      return
    }
    const timer = window.setTimeout(() => setLingering(false), PALETTE_CLOSE_LINGER_MS)
    return () => window.clearTimeout(timer)
  }, [visible])
  // Reopening must invalidate a pending create lookup from the previous content mount.
  const createLookupGuard = useMemo(() => createWorktreePaletteRequestGuard(), [])

  if (!visible && !lingering) {
    return null
  }
  return (
    <WorktreeJumpPaletteContent
      visible={visible}
      lingering={lingering}
      createLookupGuard={createLookupGuard}
    />
  )
}

function WorktreeJumpPaletteContent({
  visible,
  lingering,
  createLookupGuard
}: {
  visible: boolean
  lingering: boolean
  createLookupGuard: ReturnType<typeof createWorktreePaletteRequestGuard>
}): React.JSX.Element {
  const { resultsReady, revealResultsNow } = useResultsReadyAfterOpeningPaint(
    visible,
    peekPendingCmdJEarlyGestures().length > 0 || hasPendingCmdJRowIndexJump()
  )
  const controller = useWorktreeJumpPaletteController({
    visible,
    lingering,
    resultsReady,
    revealResultsNow,
    createLookupGuard
  })
  return (
    <WorktreeJumpPaletteSurface
      controller={controller}
      resultsReady={resultsReady}
      revealResultsNow={revealResultsNow}
    />
  )
}
