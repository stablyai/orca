import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { SettingsFocusChain } from './settings-nav-drawer-handle'
import { element, runInLayoutEffect } from './settings-shell-focus-chains'

/**
 * Entering a compact sub-page (its identity changes, not a remount of its back row) starts at the top
 * with the back route focused when the opener's focus was lost. A deep target owns its own scroll and
 * focus; a cancelled search or a late title changes nothing.
 */
export function useSettingsSubPageEntry(args: {
  subPageKey: string | null
  compact: boolean
  rootRef: RefObject<HTMLElement | null>
  contentScrollRef: RefObject<HTMLElement | null>
  hasPendingTarget: () => boolean
  inLayoutEffectRef: { current: boolean }
  requestFocus: (chain: SettingsFocusChain, options: { token: number }) => void
  pickChain: () => SettingsFocusChain
  bumpToken: () => number
}): void {
  const { subPageKey } = args
  const argsRef = useRef(args)
  useLayoutEffect(() => {
    argsRef.current = args
  })
  const subPageKeyRef = useRef(subPageKey)
  useLayoutEffect(() => {
    const previous = subPageKeyRef.current
    subPageKeyRef.current = subPageKey
    const { compact, rootRef, contentScrollRef, hasPendingTarget } = argsRef.current
    if (!compact || subPageKey === null || subPageKey === previous || hasPendingTarget()) {
      return
    }
    contentScrollRef.current?.scrollTo({ top: 0 })
    const active = document.activeElement
    if (
      active &&
      active !== document.body &&
      active !== document.documentElement &&
      active.isConnected
    ) {
      return
    }
    const root = rootRef.current
    const { inLayoutEffectRef, requestFocus, pickChain, bumpToken } = argsRef.current
    runInLayoutEffect(inLayoutEffectRef, () =>
      requestFocus(
        [
          () => element(root?.querySelector<HTMLElement>('[data-settings-parent-action="row"]')),
          () => element(root?.querySelector<HTMLElement>('[data-settings-parent-action="crumb"]')),
          ...pickChain()
        ],
        { token: bumpToken() }
      )
    )
  }, [subPageKey])
}
