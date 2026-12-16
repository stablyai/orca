import { memo, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { loadLazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createWorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { PALETTE_CLOSE_LINGER_MS } from './worktree-jump-palette-model'
import { WorktreeJumpPaletteSurface } from './worktree-jump-palette-surface'
import { useWorktreeJumpPaletteController } from './use-worktree-jump-palette-controller'
import { useResultsReadyAfterOpeningPaint } from './state/use-results-ready-after-opening-paint'
import type WorktreeJumpPaletteSettings from './state/WorktreeJumpPaletteSettings'
import type { WorktreeJumpPaletteStoreState } from './state/use-worktree-jump-palette-store-state'

const SETTINGS_PENDING_MS = 150
const SETTINGS_TIMEOUT_MS = 2000

const importPaletteSettings = () => import('./state/WorktreeJumpPaletteSettings')

const PaletteSettingsLoader = memo(function PaletteSettingsLoader({
  visible,
  paintReady,
  settingsStatus,
  setSettingsState
}: Pick<WorktreeJumpPaletteStoreState, 'visible' | 'settingsStatus' | 'setSettingsState'> & {
  paintReady: boolean
}) {
  const [PaletteSettings, setPaletteSettings] = useState<typeof WorktreeJumpPaletteSettings>()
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
    if (failed || ready || PaletteSettings) {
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
    // Each attempt owns its import so a timed-out promise cannot capture a later Retry.
    void loadLazyWithRetry(importPaletteSettings, {
      canRecover: () => false
    }).then((module) => {
      if (active) {
        active = false
        setPaletteSettings(() => module.default)
      }
    }, fail)
    return () => {
      active = false
      window.clearTimeout(timeout)
      window.clearTimeout(pending)
    }
  }, [visible, failed, ready, retrying, setSettingsState, PaletteSettings])
  return visible && paintReady && PaletteSettings ? (
    <PaletteSettings onSections={setSettingsState} />
  ) : null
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
        paintReady={paintReady}
        settingsStatus={controller.settingsStatus}
        setSettingsState={controller.setSettingsState}
      />
      <WorktreeJumpPaletteSurface controller={controller} revealResultsNow={revealResultsNow} />
    </>
  )
}
