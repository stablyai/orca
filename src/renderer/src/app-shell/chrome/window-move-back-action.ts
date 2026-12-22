import { useCallback, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  currentWindowKey,
  isTabWindow,
  releaseWindowItem,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  landsOnlyInMain,
  windowReleaseDestinations
} from '../../../../shared/window-ownership/window-release-destinations'

/** Release every claim of these windows in turn (one transfer per workspace at a time); each closes once main commits. */
export function useMoveBackAction(windowKeys?: readonly string[]): {
  readonly movingBack: boolean
  readonly moveBack: () => void
} {
  const [movingBack, setMovingBack] = useState(false)
  const movingBackRef = useRef(false)
  const keysKey = windowKeys?.join('\n')
  const moveBack = useCallback(() => {
    if (movingBackRef.current) {
      return
    }
    movingBackRef.current = true
    setMovingBack(true)
    const keys = keysKey === undefined ? [currentWindowKey()] : keysKey.split('\n').filter(Boolean)
    void (async () => {
      for (const windowKey of keys) {
        await releaseWindowItem(windowKey).catch((error: unknown) => {
          console.warn('[ownership] Move back failed:', error)
        })
      }
    })().finally(() => {
      movingBackRef.current = false
      setMovingBack(false)
    })
  }, [keysKey])
  return { movingBack, moveBack }
}

/** Destination-aware label for the toolbar Move back control; agrees with the app menu and the bulk menus. */
export function useMoveBackDestinationLabel(): string {
  const t = useTranslate()
  const snapshot = useWindowOwnershipSnapshot()
  const destinations = windowReleaseDestinations(currentWindowKey(), snapshot)
  if (landsOnlyInMain(destinations)) {
    return t('sidebar.windowMenu.moveBackToMainWindow', 'Move to Main Window')
  }
  const [parentKey] = destinations
  if (destinations.size > 1 || parentKey === undefined) {
    return t('tabWindow.moveBack', 'Move Back')
  }
  const parentKind = snapshot.claims.find((entry) => entry.windowKey === parentKey)?.claims[0]?.kind
  if (!isTabWindow() && parentKind === 'bot') {
    return t('window.workspaceHeader.moveBackToBot', 'Move back to bot window')
  }
  if (!isTabWindow() && parentKind === 'project') {
    return t('window.workspaceHeader.moveBackToProject', 'Move back to project window')
  }
  return t('window.tabHeader.moveBackTo', 'Move back to {{window}}', {
    window: formatWindowLabel(parentKey, snapshot, t)
  })
}
