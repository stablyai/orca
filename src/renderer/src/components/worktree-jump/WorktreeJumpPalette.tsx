import { memo, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createWorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { PALETTE_CLOSE_LINGER_MS } from './worktree-jump-palette-model'
import { WorktreeJumpPaletteSurface } from './worktree-jump-palette-surface'
import { useWorktreeJumpPaletteController } from './use-worktree-jump-palette-controller'
import { useResultsReadyAfterOpeningPaint } from './state/use-results-ready-after-opening-paint'
import type { WorktreeJumpPaletteStoreState } from './state/use-worktree-jump-palette-store-state'

const PaletteSettings = lazyWithPreload(() => import('./state/WorktreeJumpPaletteSettings'), {
  // Optional search results must never reload the window.
  canRecover: () => false
})

const PaletteSettingsLoader = memo(function PaletteSettingsLoader({
  visible,
  resultsReady,
  settingsStatus,
  setSettingsState
}: Pick<
  WorktreeJumpPaletteStoreState,
  'visible' | 'resultsReady' | 'settingsStatus' | 'setSettingsState'
>) {
  const [loaded, setLoaded] = useState(PaletteSettings.isLoaded)
  useLayoutEffect(() => {
    if (!visible && settingsStatus === 'failed') {
      setSettingsState('loading')
    }
    if (!visible || loaded || settingsStatus === 'failed') {
      return
    }
    let active = true
    void PaletteSettings.load().then(
      () => {
        if (active) {
          setLoaded(true)
        }
      },
      () => {
        if (active) {
          setSettingsState('failed')
        }
      }
    )
    return () => {
      active = false
    }
  }, [visible, loaded, settingsStatus, setSettingsState])
  return loaded && resultsReady ? <PaletteSettings onSections={setSettingsState} /> : null
})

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
  const { resultsReady, revealResultsNow } = useResultsReadyAfterOpeningPaint(visible)
  const controller = useWorktreeJumpPaletteController({
    visible,
    lingering,
    resultsReady,
    revealResultsNow,
    createLookupGuard
  })
  return (
    <>
      <PaletteSettingsLoader
        visible={visible}
        resultsReady={resultsReady}
        settingsStatus={controller.settingsStatus}
        setSettingsState={controller.setSettingsState}
      />
      <WorktreeJumpPaletteSurface
        controller={controller}
        resultsReady={resultsReady}
        revealResultsNow={revealResultsNow}
      />
    </>
  )
}
