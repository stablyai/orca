import { memo, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { loadLazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createWorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { PALETTE_CLOSE_LINGER_MS } from './worktree-jump-palette-model'
import { HostMessageSearch } from './results/use-palette-message-search'
import { WorktreeJumpPaletteSurface } from './worktree-jump-palette-surface'
import {
  useWorktreeJumpPaletteController,
  type WorktreeJumpPaletteController
} from './use-worktree-jump-palette-controller'
import { useResultsReadyAfterOpeningPaint } from './state/use-results-ready-after-opening-paint'
import type WorktreeJumpPaletteSettings from './state/WorktreeJumpPaletteSettings'
import { createPaletteSettingsLoader } from './state/palette-settings-load'

const SETTINGS_PENDING_MS = 150

const waitForSettings = createPaletteSettingsLoader(() =>
  loadLazyWithRetry(() => import('./state/WorktreeJumpPaletteSettings'), {
    canRecover: () => false
  })
)

const PaletteSettingsLoader = memo(function PaletteSettingsLoader({
  openSession,
  includesSettings,
  paintReady,
  settingsStatus,
  settingsUnavailable,
  setSettingsState
}: Pick<
  WorktreeJumpPaletteController,
  'openSession' | 'includesSettings' | 'settingsStatus' | 'settingsUnavailable' | 'setSettingsState'
> & {
  paintReady: boolean
}) {
  const [PaletteSettings, setPaletteSettings] = useState<typeof WorktreeJumpPaletteSettings>()
  // Give the compositor a frame to present Jump before building an unused catalog.
  const needsCatalog = includesSettings || settingsStatus === 'ready'
  const { resultsReady: idleReady } = useResultsReadyAfterOpeningPaint(
    !!openSession && paintReady && !needsCatalog
  )
  const catalogReady = paintReady && (needsCatalog || idleReady)
  useLayoutEffect(() => {
    if (!openSession || settingsStatus !== 'loading' || PaletteSettings) {
      return
    }
    const pending = window.setTimeout(() => setSettingsState('slow'), SETTINGS_PENDING_MS)
    return () => window.clearTimeout(pending)
  }, [openSession, settingsStatus, setSettingsState, PaletteSettings])

  useLayoutEffect(() => {
    if (!openSession || settingsUnavailable || PaletteSettings) {
      return
    }
    const controller = new AbortController()
    void waitForSettings(controller.signal).then((result) => {
      if (!result || controller.signal.aborted) {
        return
      }
      if (result.status === 'loaded') {
        setPaletteSettings(() => result.module.default)
      } else {
        setSettingsState(result.status)
      }
    })
    return () => controller.abort()
  }, [openSession, settingsUnavailable, setSettingsState, PaletteSettings])
  return openSession && catalogReady && PaletteSettings ? (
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
        openSession={controller.openSession}
        includesSettings={controller.includesSettings}
        settingsUnavailable={controller.settingsUnavailable}
        paintReady={paintReady}
        settingsStatus={controller.settingsStatus}
        setSettingsState={controller.setSettingsState}
      />
      {controller.messageSearch.searches.map(({ key, ...search }) => (
        <HostMessageSearch key={key} {...search} />
      ))}
      <WorktreeJumpPaletteSurface controller={controller} revealResultsNow={revealResultsNow} />
    </>
  )
}
