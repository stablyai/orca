import { useLayoutEffect, type RefObject } from 'react'

/** Tells the dock row beside the composer whether the composer shows notices. */
export function useNativeChatDockNoticesFlag(
  root: RefObject<HTMLElement | null>,
  hasNotices: boolean
): void {
  useLayoutEffect(() => {
    const sibling = root.current?.parentElement
    if (sibling?.hasAttribute('data-native-chat-composer-dock-sibling')) {
      sibling.toggleAttribute('data-composer-has-notices', hasNotices)
    }
  }, [root, hasNotices])
}
