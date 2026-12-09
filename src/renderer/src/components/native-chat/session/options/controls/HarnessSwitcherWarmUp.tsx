import { useCallback, useEffect, useState } from 'react'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useNativeChatPaneShown } from '../../../pane/ownership/native-chat-pane-lifetime'
import { useHarnessSwitcherEntries, type HarnessSwitchSource } from './use-harness-switcher-entries'

export const HARNESS_WARM_MS = 10_000
const MAX_WARMED_KEYS = 64

// One warm read at a time, and one per workspace: another would ask the host again for what the first just read.
let releaseLive: (() => void) | null = null
const warmedKeys = new Set<string>()

const rememberWarmedKey = (key: string) => {
  if (warmedKeys.has(key)) {
    return
  }
  if (warmedKeys.size >= MAX_WARMED_KEYS) {
    const oldest = warmedKeys.values().next().value
    if (oldest !== undefined) {
      warmedKeys.delete(oldest)
    }
  }
  warmedKeys.add(key)
}

const harnessWarmKey = (source: HarnessSwitchSource): string =>
  source.worktreeId ??
  (source.target?.kind === 'environment' ? `environment:${source.target.environmentId}` : 'local')

/** A hover or focus of the picker button asks for the read; it is given up after a short while, so a closed picker holds nothing. */
export function useHarnessWarmUp(harnessSwitch: HarnessSwitchSource | null | undefined): {
  warm: boolean
  request: () => void
} {
  const key = harnessSwitch ? harnessWarmKey(harnessSwitch) : null
  const [requestedAt, setRequestedAt] = useState(0)
  const release = useCallback(() => setRequestedAt(0), [])
  useEffect(() => {
    if (!requestedAt) {
      return undefined
    }
    releaseLive = release
    const timer = setTimeout(release, HARNESS_WARM_MS)
    return () => {
      clearTimeout(timer)
      if (releaseLive === release) {
        releaseLive = null
      }
    }
  }, [release, requestedAt])
  const request = useCallback(() => {
    if (key === null || warmedKeys.has(key)) {
      return
    }
    // Release the previous owner before mounting the next so peak live warm observers stays at 1.
    if (releaseLive && releaseLive !== release) {
      releaseLive()
    }
    releaseLive = release
    setRequestedAt(Date.now())
  }, [key, release])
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
  const key = harnessWarmKey(harnessSwitch)
  // Marked only once the read really starts, so a hidden pane's request does not use it up.
  useEffect(() => {
    rememberWarmedKey(key)
  }, [key])
  return null
}
