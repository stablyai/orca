// Layout-owner build: who runs a window tab's first start, decided once from main's answer before the pane connects.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'

/** `asking` until main answers; `main` and `window` are final. */
export type PaneStartOwner = 'asking' | 'main' | 'window'

type Latch = {
  owner: PaneStartOwner
  /** Main's refusal of a start it may have run: the pane shows it when nothing is there to attach. */
  failure?: string
  /** The first attach is to the start this window asked for; later ones (remounts) are reattaches. */
  freshAttachClaimed?: true
  waiters: Set<() => void>
}

const MAX_PANES = 256
const latches = new Map<string, Latch>()
/** Tabs main wrote unstarted for this window: main starts each when its pane first connects. */
const startsAtFirstConnect = new Set<string>()

function trimLatches(): void {
  for (const oldest of latches.keys()) {
    if (latches.size <= MAX_PANES) {
      break
    }
    latches.delete(oldest)
  }
}

function trimStartsAtFirstConnect(): void {
  for (const oldest of startsAtFirstConnect) {
    if (startsAtFirstConnect.size <= MAX_PANES) {
      break
    }
    startsAtFirstConnect.delete(oldest)
  }
}

/** The window asked main to start this pane; its connect waits for the answer. */
export function askMainToStartPane(paneKey: string): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  latches.delete(paneKey)
  latches.set(paneKey, { owner: 'asking', waiters: new Set() })
  trimLatches()
}

/** Main's answer: one-way, from `asking` only. A pane no tab create asked about gets `window`. */
export function settlePaneStartOwner(
  paneKey: string,
  owner: 'main' | 'window',
  failure?: string
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const latch = latches.get(paneKey)
  if (!latch) {
    if (owner === 'window') {
      latches.set(paneKey, { owner, waiters: new Set() })
      trimLatches()
    }
    return
  }
  if (latch.owner !== 'asking') {
    return
  }
  latch.owner = owner
  if (failure) {
    latch.failure = failure
  }
  const waiters = [...latch.waiters]
  latch.waiters.clear()
  for (const waiter of waiters) {
    waiter()
  }
}

/**
 * Main wrote the tab and started nothing (its workspace is not shown): the waiting pane connects
 * as a restored one does, and main starts it at that first connect, when the window would have.
 */
export function startPaneAtFirstConnect(paneKey: string): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const latch = latches.get(paneKey)
  if (!latch || latch.owner !== 'asking') {
    return
  }
  latches.delete(paneKey)
  startsAtFirstConnect.add(paneKey)
  trimStartsAtFirstConnect()
  for (const waiter of latch.waiters) {
    waiter()
  }
}

/** True once for a pane `startPaneAtFirstConnect` released: start it now, shown or not. */
export function takePaneStartAtFirstConnect(paneKey: string): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  return startsAtFirstConnect.delete(paneKey)
}

/** Main ran the first-connect start this window's create deferred: its attach claims it as fresh. */
export function notePaneStartedByMainForWindow(paneKey: string): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  if (!latches.has(paneKey)) {
    latches.set(paneKey, { owner: 'main', waiters: new Set() })
    trimLatches()
  }
}

/** Undefined for a pane no tab create asked main about: its connect runs as before. */
export function paneStartOwner(paneKey: string): PaneStartOwner | undefined {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return undefined
  }
  return latches.get(paneKey)?.owner
}

/** True once per start main ran for the window: that attach counts as the window's fresh spawn. */
export function claimFreshPaneStart(paneKey: string): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  const latch = latches.get(paneKey)
  if (!latch || latch.owner !== 'main' || latch.freshAttachClaimed) {
    return false
  }
  latch.freshAttachClaimed = true
  return true
}

export function paneStartFailure(paneKey: string): string | undefined {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return undefined
  }
  return latches.get(paneKey)?.failure
}

/** Runs `settled` once main answers; the returned teardown drops the wait. */
export function whenPaneStartOwnerSettles(paneKey: string, settled: () => void): () => void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    settled()
    return () => {}
  }
  const latch = latches.get(paneKey)
  if (!latch || latch.owner !== 'asking') {
    settled()
    return () => {}
  }
  latch.waiters.add(settled)
  return () => latch.waiters.delete(settled)
}

/** The tab closed: none of its panes will connect. */
export function forgetPaneStartOwnersForTab(tabId: string): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  for (const keys of [latches.keys(), startsAtFirstConnect.values()]) {
    for (const paneKey of keys) {
      if (paneKey.startsWith(`${tabId}:`)) {
        latches.delete(paneKey)
        startsAtFirstConnect.delete(paneKey)
      }
    }
  }
}

export function resetPaneStartOwnersForTests(): void {
  latches.clear()
  startsAtFirstConnect.clear()
}
