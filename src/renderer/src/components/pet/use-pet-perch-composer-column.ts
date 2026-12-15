import { useContext, useEffect, useRef, type RefObject } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { composerStackPerchEdge } from './pet-composer-perch'
import { NativeChatFocusedSurfaceRootContext } from '../native-chat/native-chat-focused-surface-root'

/** Returns the ref for the composer's column (its notices, joined card and box). While perching is on, `enabled` and
 *  the column's chat surface is the focused pane, keeps the top edge of the composer's stack (the column plus its
 *  dock's tray rows) registered under `paneKey`; removes it when any of those turns off or on unmount. The pane root
 *  is observed because a pane resize can move the column without resizing it. */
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
    const tray =
      element
        .closest('[data-native-chat-dock]')
        ?.querySelector<HTMLElement>('[data-native-chat-composer-tray-column]') ?? null
    const report = (): void => {
      appStoreActions.setPetPerchComposerRect(
        paneKey,
        composerStackPerchEdge(
          element.getBoundingClientRect(),
          tray ? tray.getBoundingClientRect() : null
        )
      )
    }
    const observer = new ResizeObserver(report)
    observer.observe(element)
    if (tray) {
      observer.observe(tray)
    }
    if (surfaceRoot.current) {
      observer.observe(surfaceRoot.current)
    }
    return () => {
      observer.disconnect()
      appStoreActions.setPetPerchComposerRect(paneKey, null)
    }
  }, [perchOn, surfaceRoot, paneKey])
  return column
}
