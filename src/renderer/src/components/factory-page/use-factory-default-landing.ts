import { useEffect, useRef, useState } from 'react'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { FACTORY_LANDING_SEEN_ID } from '../../../../shared/feature-education/feature-tips'
import {
  isFactoryEngineConfigured,
  shouldLandOnFactory,
  type FactoryLandingState
} from './factory-landing-rule'
import { QUIBO_FACTORY_PLUGIN_KEY } from './quibo-factory-view'
import { useFactoryAvailable } from './use-factory-available'

// A landing later than this would pull the screen out from under someone already reading it.
const LANDING_DEADLINE_MS = 5000

function readLandingState(): FactoryLandingState {
  const { activeView, activeModal, activeWorktreeId, featureTipsSeenIds } = useAppStore.getState()
  const landedBefore = featureTipsSeenIds.includes(FACTORY_LANDING_SEEN_ID)
  return { activeView, activeModal, activeWorktreeId, landedBefore }
}

/** Lands on the Factory on the first launch with an engine configured. Reads settings only, never the engine. */
export function useFactoryDefaultLanding(): void {
  const restored = useAppStoreKey('hydrationSucceeded')
  const available = useFactoryAvailable()
  const settledRef = useRef(false)
  const [atStartup, setAtStartup] = useState<FactoryLandingState | null>(null)

  useEffect(() => {
    const settle = (): void => {
      settledRef.current = true
    }
    window.addEventListener('pointerdown', settle, true)
    window.addEventListener('keydown', settle, true)
    return () => {
      window.removeEventListener('pointerdown', settle, true)
      window.removeEventListener('keydown', settle, true)
    }
  }, [])

  useEffect(() => {
    if (!restored) {
      return
    }
    setAtStartup(readLandingState())
    const timer = setTimeout(() => {
      settledRef.current = true
    }, LANDING_DEADLINE_MS)
    return () => clearTimeout(timer)
  }, [restored])

  useEffect(() => {
    if (!atStartup || !available || !isMainWindow()) {
      return
    }
    let cancelled = false
    void window.api.plugins
      ?.getSettings?.({ pluginKey: QUIBO_FACTORY_PLUGIN_KEY })
      .then((snapshot) => {
        if (cancelled || !snapshot || !isFactoryEngineConfigured(snapshot.values)) {
          return
        }
        // Spent even when input or a deep link wins, so a later launch keeps the user's view.
        appStoreActions.markFeatureTipsSeen([FACTORY_LANDING_SEEN_ID])
        if (!settledRef.current && shouldLandOnFactory(atStartup, readLandingState())) {
          appStoreActions.openFactoryPage()
        }
      })
      .catch((error) => console.warn('Factory landing skipped:', error))
    return () => {
      cancelled = true
    }
  }, [atStartup, available])
}
