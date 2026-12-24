// Whether the Connect Slack dialog that began an action is still the one open.
import { useLayoutEffect, type RefObject } from 'react'

/** One open of the dialog, compared by identity. */
export type SetupMount = {
  readonly openedAt: number
  readonly admission: AbortController
  started: boolean
}

/** Keeps `mounted` on the open dialog, and null once it closed. */
export function useSetupMount(mounted: RefObject<SetupMount | null>): void {
  useLayoutEffect(() => {
    const mount: SetupMount = {
      openedAt: Date.now(),
      admission: new AbortController(),
      started: false
    }
    mounted.current = mount
    return () => {
      mount.admission.abort()
      mounted.current = null
    }
  }, [mounted])
}
