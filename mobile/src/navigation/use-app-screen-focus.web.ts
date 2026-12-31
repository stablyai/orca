import { useEffect, useSyncExternalStore } from 'react'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'

const never = (): (() => void) => () => {}

/** Whether this app screen is the one in view, from its first render. */
export function useAppScreenFocused(): boolean {
  const computers = readPageComputers()
  return useSyncExternalStore(computers?.onFacts ?? never, () => computers?.facts().focused ?? true)
}

/** Runs while this app screen is the one in view. A page learns that from the app, which covers it. */
export function useAppScreenFocus(effect: () => undefined | void | (() => void)): void {
  const focused = useAppScreenFocused()
  useEffect(() => (focused ? effect() : undefined), [effect, focused])
}
