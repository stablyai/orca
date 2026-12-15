import { useContext, useEffect, useRef, type RefObject } from 'react'
import { autoUpdate } from '@floating-ui/dom'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { composerStackPerchEdge } from './pet-composer-perch'
import { NativeChatFocusedSurfaceRootContext } from '../native-chat/native-chat-focused-surface-root'

/** Returns the ref for the composer's column (its notices, joined card and box). While perching is on, `enabled` and
 *  the column's chat surface is the focused pane, keeps the top edge of the composer's stack (the column plus its
 *  dock's tray rows) registered under `paneKey` while the dock shows it; removes it when any of those turns off or on unmount. It re-reads the
 *  edge when the column or its pane root resizes and when the column moves without resizing, e.g. a pane reorder. */
export function usePetPerchComposerColumn(
  enabled: boolean,
  paneKey: string
): RefObject<HTMLDivElement | null> {
  const column = useRef<HTMLDivElement>(null)
  const focusedRoot = useContext(NativeChatFocusedSurfaceRootContext)
  const surfaceRoot = enabled ? focusedRoot : null
  const perchOn = useAppStoreKey('petPerchOnComposer')
  useEffect(() => {
    const element = column.current
    if (!perchOn || !surfaceRoot || !element) {
      return
    }
    const dock = element.closest<HTMLElement>('[data-native-chat-dock]')
    const tray = dock?.querySelector<HTMLElement>('[data-native-chat-composer-tray-column]') ?? null
    const report = (): void => {
      appStoreActions.setPetPerchComposerRect(
        paneKey,
        composerStackPerchEdge(
          element.getBoundingClientRect(),
          tray ? tray.getBoundingClientRect() : null,
          dock ? dock.getBoundingClientRect() : null
        )
      )
    }
    const stopTracking = autoUpdate(element, surfaceRoot.current, report, {
      ancestorScroll: false,
      layoutShift: true
    })
    const trayObserver = new ResizeObserver(report)
    if (tray) {
      trayObserver.observe(tray)
    }
    return () => {
      stopTracking()
      trayObserver.disconnect()
      appStoreActions.setPetPerchComposerRect(paneKey, null)
    }
  }, [perchOn, surfaceRoot, paneKey])
  return column
}
