import { useCallback, useEffect, useState } from 'react'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useNativeChatPaneShown } from '../../../pane/ownership/native-chat-pane-lifetime'
import { useHarnessSwitcherEntries, type HarnessSwitchSource } from './use-harness-switcher-entries'

export const HARNESS_WARM_MS = 10_000

/** A hover or focus of the picker button asks for the read; it is given up after a short while, so a closed picker holds nothing. */
export function useHarnessWarmUp(): { warm: boolean; request: () => void } {
  const [requestedAt, setRequestedAt] = useState(0)
  useEffect(() => {
    if (!requestedAt) {
      return undefined
    }
    const timer = setTimeout(() => setRequestedAt(0), HARNESS_WARM_MS)
    return () => clearTimeout(timer)
  }, [requestedAt])
  const request = useCallback(() => setRequestedAt(Date.now()), [])
  return { warm: requestedAt !== 0, request }
}

/** Reads the switcher's agents ahead of an open, so even a keyboard first open has them. */
export function HarnessSwitcherWarmUp({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  // Only an on-screen composer, not one kept connected while a workspace hands off to it.
  const paneShown = useNativeChatPaneShown()
  const shown = useAppStateViewActive() && paneShown
  return shown ? <WarmEntries harnessSwitch={harnessSwitch} /> : null
}

function WarmEntries({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  useHarnessSwitcherEntries(harnessSwitch, undefined)
  return null
}
