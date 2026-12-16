import { memo, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createWorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { PALETTE_CLOSE_LINGER_MS } from './worktree-jump-palette-model'
import { WorktreeJumpPaletteSurface } from './worktree-jump-palette-surface'
import { useWorktreeJumpPaletteController } from './use-worktree-jump-palette-controller'
import { useResultsReadyAfterOpeningPaint } from './state/use-results-ready-after-opening-paint'
import type { WorktreeJumpPaletteStoreState } from './state/use-worktree-jump-palette-store-state'

const SETTINGS_PENDING_MS = 150
const SETTINGS_TIMEOUT_MS = 2000

const PaletteSettings = lazyWithPreload(() => import('./state/WorktreeJumpPaletteSettings'), {
  // Optional search results must never reload the window.
  canRecover: () => false
})

const PaletteSettingsLoader = memo(function PaletteSettingsLoader({
  visible,
  settingsStatus,
  setSettingsState
}: Pick<WorktreeJumpPaletteStoreState, 'visible' | 'settingsStatus' | 'setSettingsState'>) {
  const [loaded, setLoaded] = useState(PaletteSettings.isLoaded)
  const failed = settingsStatus === 'failed'
  const retrying = settingsStatus === 'retrying'
  const ready = settingsStatus === 'ready'
  useLayoutEffect(() => {
    if (!visible) {
      if (!ready) {
        setSettingsState('loading')
      }
      return
    }
    if (failed || ready) {
      return
    }
    let active = true
    const fail = (): void => {
      if (active) {
        active = false
        setSettingsState('failed')
      }
    }
    const timeout = window.setTimeout(fail, SETTINGS_TIMEOUT_MS)
    const pending = window.setTimeout(() => {
      if (active && !retrying) {
        setSettingsState('slow')
      }
    }, SETTINGS_PENDING_MS)
    void PaletteSettings.load().then(() => {
      if (active) {
        setLoaded(true)
      }
    }, fail)
    return () => {
      active = false
      window.clearTimeout(timeout)
      window.clearTimeout(pending)
    }
  }, [visible, failed, ready, retrying, setSettingsState])
  return visible && loaded && !failed ? <PaletteSettings onSections={setSettingsState} /> : null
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
  const { resultsReady: paintReady, revealResultsNow } = useResultsReadyAfterOpeningPaint(visible)
  const controller = useWorktreeJumpPaletteController({
    visible,
    lingering,
    paintReady,
    revealResultsNow,
    createLookupGuard
  })
  return (
    <>
      <PaletteSettingsLoader
        visible={visible}
        settingsStatus={controller.settingsStatus}
        setSettingsState={controller.setSettingsState}
      />
      <WorktreeJumpPaletteSurface controller={controller} revealResultsNow={revealResultsNow} />
    </>
  )
}
