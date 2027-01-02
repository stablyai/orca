import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import { hasUndoneContextualTourAction } from '#shared/feature-education/contextual-tours/contextual-tour-action-steps'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runActiveNativeChatSplit } from '@/components/native-chat/pane/routing/native-chat-layout-actions'
import {
  getContextualTour,
  type ContextualTourStepAction
} from '#shared/feature-education/contextual-tours/contextual-tours'
import { isContextualTourAllowedForModal } from '@/lib/contextual-tours/contextual-tour-gate'
import {
  areContextualTourRenderStatesEqual,
  measureContextualTourOverlayRenderState,
  type MeasuredContextualTourTarget
} from './contextual-tour-overlay-measurement'
import {
  ContextualTourOverlaySurface,
  handleContextualTourOverlayKeyDown,
  type ActiveTourRenderState
} from './ContextualTourOverlaySurface'
import { requestActiveTerminalPaneSplit } from '@/components/tab-bar/pane-actions/request-active-terminal-pane-split'
import { performContextualTourStepAction } from './contextual-tour-step-actions'
import { useContextualTourFocus } from './use-contextual-tour-focus'
import { useContextualTourMeasureTriggers } from './use-contextual-tour-measure-triggers'
import {
  newContextualTourRun,
  useContextualTourExposure,
  useContextualTourRun
} from './use-contextual-tour-telemetry'
import { openWorkspaceCreationComposerWithTourHandoff } from './workspace-creation-tour-handoff'
import { useTourHeldByStartPage } from './start-page-tour-gate'
import { BROWSER_CLIENT_HOSTED_REMOTE_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import { useBrowserExtensionsBanner } from './browser-extensions-banner-look'
import { CHROME_WEB_STORE_HOME_URL } from '#shared/browser/extensions/browser-extension-webstore'
import { appStoreActions } from '@/store/actions'

export function ContextualTourOverlay(): JSX.Element | null {
  const t = useTranslate()
  const activeTourId = useAppStoreKey('activeContextualTourId')
  const activeStepIndex = useAppStoreKey('activeContextualTourStepIndex')
  const activeTourSource = useAppStoreKey('activeContextualTourSource')
  const wasFeaturePreviouslyInteracted = useAppStoreKey(
    'activeContextualTourWasFeaturePreviouslyInteracted'
  )
  const activeModal = useAppStoreKey('activeModal')
  const heldByStartPage = useTourHeldByStartPage(activeTourId, activeTourSource)
  const onboardingVisible = useAppStoreKey('contextualToursOnboardingVisible')
  const blockingSurfaceVisible = useAppStoreKey('contextualToursBlockingSurfaceVisible')
  const activeTourSuppressed = useAppStoreKey('activeContextualTourSuppressed')
  const keybindings = useAppStoreKey('keybindings')
  const activeTourHasUndoneAction = useAppStoreKey('featureInteractions', (interactions) =>
    activeTourId
      ? hasUndoneContextualTourAction(
          getContextualTour(activeTourId),
          interactions,
          activeStepIndex
        )
      : false
  )
  const activeTabId = useAppStoreKey('activeTabId')
  const activeBrowserTabId = useAppStoreKey('activeBrowserTabId')
  const activeTabType = useAppStoreKey('activeTabType')
  const sidebarOpen = useAppStoreKey('sidebarOpen')
  const { markContextualToursSeen, advanceContextualTour } = appStoreActions
  const { regressContextualTour, dismissContextualTour } = appStoreActions
  const { completeContextualTour, cancelContextualTour } = appStoreActions
  const { detachContextualTourSource, setSidebarOpen } = appStoreActions
  const { openTaskPage, openModal } = appStoreActions
  const { openSettingsTarget, openSettingsPage } = appStoreActions
  const openBrowserProfileTab = appStoreActions.openBrowserProfileTabInActiveWorkspace
  const [renderState, setRenderState] = useState<ActiveTourRenderState | null>(null)
  const extensionsBanner = useBrowserExtensionsBanner(activeTourId, renderState)
  const panelRef = useRef<HTMLElement | null>(null)
  const measuredTargetRef = useRef<MeasuredContextualTourTarget | null>(null)
  const markedTourIdRef = useRef<string | null>(null)
  const renderedStepIndexRef = useRef<number | null>(null)

  const activeTour = useMemo(
    () => (activeTourId ? getContextualTour(activeTourId) : null),
    [activeTourId]
  )
  const { runRef, emitOutcome } = useContextualTourRun(activeTourId, activeTourSource)

  useLayoutEffect(() => {
    if (!activeTourId) {
      setRenderState(null)
      return
    }
    // Reset before layout measurement; a later passive reset could hide the freshly measured tour.
    markedTourIdRef.current = null
    runRef.current = newContextualTourRun(activeTour?.steps.length ?? 1)
    setRenderState(null)
  }, [activeTour?.steps.length, activeTourId, runRef])

  useEffect(() => {
    if (!activeTour || !activeTourId) {
      return
    }
    if (
      onboardingVisible ||
      blockingSurfaceVisible ||
      activeTourSuppressed ||
      heldByStartPage ||
      !isContextualTourAllowedForModal(activeTour, activeModal)
    ) {
      emitOutcome('cancelled')
      cancelContextualTour(activeTourId)
    }
  }, [
    activeModal,
    activeTourSuppressed,
    activeTour,
    activeTourId,
    blockingSurfaceVisible,
    cancelContextualTour,
    emitOutcome,
    heldByStartPage,
    onboardingVisible
  ])

  const measureTourOverlay = useCallback((): void => {
    if (!activeTour || activeTourId === null) {
      measuredTargetRef.current = null
      setRenderState(null)
      return
    }

    runRef.current.definedStepCount = activeTour.steps.length
    const measurement = measureContextualTourOverlayRenderState({
      tour: activeTour,
      activeStepIndex,
      sidebarOpen,
      keybindings,
      previousTelemetryTotalSteps: runRef.current.totalSteps
    })
    runRef.current.totalSteps = Math.max(
      runRef.current.totalSteps,
      measurement.kind === 'render' ? measurement.telemetryTotalSteps : 0
    )

    if (measurement.kind !== 'render') {
      // Discard stale/detached targets so the next scroll performs a full scan.
      measuredTargetRef.current = null
      setRenderState(null)
    }
    if (measurement.kind === 'advance') {
      advanceContextualTour()
      return
    }
    if (measurement.kind === 'regress') {
      regressContextualTour()
      return
    }
    if (measurement.kind === 'wait') {
      return
    }
    if (measurement.kind === 'cancel') {
      emitOutcome('cancelled')
      cancelContextualTour(activeTourId)
      return
    }

    measuredTargetRef.current = {
      element: measurement.renderState.targetElement,
      rect: measurement.renderState.rect
    }
    renderedStepIndexRef.current = activeStepIndex
    setRenderState((previous) =>
      areContextualTourRenderStatesEqual(previous, measurement.renderState)
        ? previous
        : measurement.renderState
    )
  }, [
    activeStepIndex,
    activeTour,
    activeTourId,
    advanceContextualTour,
    cancelContextualTour,
    emitOutcome,
    keybindings,
    regressContextualTour,
    runRef,
    sidebarOpen
  ])

  useContextualTourMeasureTriggers(activeTourId, measuredTargetRef, measureTourOverlay)

  useLayoutEffect(() => {
    measureTourOverlay()
  }, [activeBrowserTabId, activeTabId, activeTabType, measureTourOverlay])

  useEffect(() => {
    if (
      !activeTourId ||
      !renderState ||
      activeTourHasUndoneAction ||
      // A step change keeps the previous step's renderState until the new step measures.
      renderedStepIndexRef.current !== activeStepIndex ||
      markedTourIdRef.current === activeTourId
    ) {
      return
    }
    // Mark seen only after the first measured target paints so missing surfaces may retry; a step
    // waiting for its action stays pending through interruptions until it succeeds or is dismissed.
    markedTourIdRef.current = activeTourId
    markContextualToursSeen([activeTourId])
  }, [
    activeStepIndex,
    activeTourHasUndoneAction,
    activeTourId,
    markContextualToursSeen,
    renderState
  ])

  useContextualTourExposure({
    runRef,
    emitOutcome,
    activeTourId,
    activeTourSource,
    activeStepIndex,
    renderState,
    wasFeaturePreviouslyInteracted
  })

  useContextualTourFocus({
    activeTourId,
    activeStepIndex,
    rendered: renderState !== null,
    panelRef
  })

  if (!activeTourId || !renderState) {
    return null
  }

  const finishTour = (): void => {
    emitOutcome('completed')
    completeContextualTour(activeTourId)
  }

  const handleStepAction = (action: ContextualTourStepAction): void => {
    extensionsBanner.trackStep(action.kind)
    performContextualTourStepAction({
      action,
      activeTabId,
      isLastStep: renderState.isLastStep,
      finishTour,
      advanceContextualTour,
      detachContextualTourSource: () => {
        if (activeTourSource) {
          detachContextualTourSource(activeTourId, activeTourSource)
        }
      },
      setSidebarOpen,
      openTaskPage,
      openModal,
      openClientHostedBrowserSettings: () => {
        openSettingsTarget({
          pane: 'browser',
          repoId: null,
          sectionId: BROWSER_CLIENT_HOSTED_REMOTE_SETTINGS_TARGET_ID
        })
        openSettingsPage()
      },
      openChromeWebStore: () =>
        openBrowserProfileTab(
          CHROME_WEB_STORE_HOME_URL,
          renderState.targetElement.getAttribute('data-browser-profile-id')
        ),
      reportChromeWebStoreOpenFailure: () =>
        toast.error(
          t('browser.extensions.openWebStoreFailed', "Couldn't open the Chrome Web Store.")
        ),
      openWorkspaceComposer: openWorkspaceCreationComposerWithTourHandoff,
      dispatchTerminalPaneSplit: requestActiveTerminalPaneSplit,
      splitActiveChat: () => {
        const { activeWorktreeId, activeGroupIdByWorktree } = useAppStore.getState()
        runActiveNativeChatSplit(
          activeWorktreeId,
          activeWorktreeId ? (activeGroupIdByWorktree[activeWorktreeId] ?? null) : null,
          'right'
        )
      },
      schedule: (callback) => {
        window.setTimeout(callback, 0)
      }
    })
  }

  return (
    <ContextualTourOverlaySurface
      activeTourId={activeTourId}
      renderState={extensionsBanner.renderState ?? renderState}
      panelRef={panelRef}
      panelHost={renderState.panelHost}
      onSkip={(id) => {
        extensionsBanner.trackStep('close')
        emitOutcome('skipped')
        dismissContextualTour(id)
      }}
      onBack={regressContextualTour}
      onNext={() => {
        if (renderState.isLastStep) {
          finishTour()
        } else {
          advanceContextualTour()
        }
      }}
      onStepAction={handleStepAction}
      onOverlayKeyDownCapture={handleContextualTourOverlayKeyDown}
    />
  )
}

export { getContextualTourCleanupOutcome } from './contextual-tour-overlay-measurement'
