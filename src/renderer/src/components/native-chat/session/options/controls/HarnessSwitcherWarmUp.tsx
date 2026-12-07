import { useEffect, useState, useSyncExternalStore } from 'react'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useNativeChatPaneShown } from '../../../pane/ownership/native-chat-pane-lifetime'
import { useHarnessSwitcherEntries, type HarnessSwitchSource } from './use-harness-switcher-entries'

// Shown composers, in mount order. After the first hover or focus of a picker button this app
// session, the first holds the read and the next takes it when it leaves.
const owners: symbol[] = []
let requested = false
const ownerListeners = new Set<() => void>()
const notifyOwners = () => ownerListeners.forEach((listener) => listener())
const subscribeOwners = (listener: () => void) => {
  ownerListeners.add(listener)
  return () => ownerListeners.delete(listener)
}
export const harnessWarmUpHolder = (): symbol | null => (requested ? (owners[0] ?? null) : null)

/** Starts the warm read, once per app session. */
export function requestHarnessWarmUp(): void {
  if (!requested) {
    requested = true
    notifyOwners()
  }
}

export function resetHarnessWarmUpForTests(): void {
  requested = false
}

/** Registers a shown composer for the warm read; returns its release. */
export function registerHarnessWarmUp(owner: symbol): () => void {
  owners.push(owner)
  notifyOwners()
  return () => {
    owners.splice(owners.indexOf(owner), 1)
    notifyOwners()
  }
}

/** Keeps the switcher's agents read from the first hover or focus, so even a keyboard first open has them. */
export function HarnessSwitcherWarmUp({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  // Only an on-screen composer, not one kept connected while a workspace hands off to it.
  const paneShown = useNativeChatPaneShown()
  const shown = useAppStateViewActive() && paneShown
  const [owner] = useState(() => Symbol('harness-warm-up'))
  // Registered on commit, so an abandoned render holds nothing; a hidden chat gives it up.
  useEffect(() => (shown ? registerHarnessWarmUp(owner) : undefined), [shown, owner])
  const holder = useSyncExternalStore(subscribeOwners, harnessWarmUpHolder)
  return holder === owner ? <WarmEntries harnessSwitch={harnessSwitch} /> : null
}

function WarmEntries({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  useHarnessSwitcherEntries(harnessSwitch, undefined)
  return null
}
