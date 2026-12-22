import { useLayoutEffect, type RefObject } from 'react'

export function useNativeChatComposerNoticesFlag(
  root: RefObject<HTMLDivElement | null>,
  hasNotices: boolean
): void {
  useLayoutEffect(() => {
    const sibling = root.current?.parentElement
    if (sibling?.hasAttribute('data-native-chat-composer-dock-sibling')) {
      sibling.toggleAttribute('data-composer-has-notices', hasNotices)
    }
  }, [root, hasNotices])
}
