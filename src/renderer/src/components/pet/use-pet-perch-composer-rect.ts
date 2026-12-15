import { useEffect, type RefObject } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

/** While perching is on and `surfaceRoot` is non-null (the focused chat pane), keeps `card`'s top edge registered under
 *  `paneKey`; removes it when either turns off or on unmount. The pane root is observed because a pane resize can move
 *  the card without resizing it. */
export function usePetPerchComposerRect(
  card: RefObject<HTMLElement | null>,
  surfaceRoot: RefObject<HTMLElement | null> | null,
  paneKey: string
): void {
  const perchOn = useAppStoreKey('petPerchOnComposer')
  useEffect(() => {
    const element = card.current
    if (!perchOn || !surfaceRoot || !element) {
      return
    }
    const report = (): void => {
      const rect = element.getBoundingClientRect()
      appStoreActions.setPetPerchComposerRect(
        paneKey,
        rect.width > 0 ? { left: rect.left, top: rect.top, width: rect.width } : null
      )
    }
    const observer = new ResizeObserver(report)
    observer.observe(element)
    if (surfaceRoot.current) {
      observer.observe(surfaceRoot.current)
    }
    return () => {
      observer.disconnect()
      appStoreActions.setPetPerchComposerRect(paneKey, null)
    }
  }, [perchOn, card, surfaceRoot, paneKey])
}
