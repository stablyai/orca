/**
 * Which panes main's legacy relay bridge serves, known before those panes mount.
 * COMPAT(legacy-relay-bridge): revisit 2027-01-15, with src/main/ssh/legacy-relay/.
 */
import type { LegacyRelayBridgedPane } from '#shared/remote-runtime/relay/legacy-relay-bridge-contract'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toHostSessionTabId
} from '#shared/workspace-layout/terminal-surface-id'
import { createListenerSet } from '#shared/collections/listener-set'

let panes: LegacyRelayBridgedPane[] = []
const listeners = createListenerSet()
/** Which pane (tab and leaf) holds each bridged PTY; a second pane never drives the same shell. */
const claims = new Map<string, string>()
let subscribed = false
let backendLost = false
let firstListing: Promise<void> = Promise.resolve()
let backendEpoch = 0
const pendingCloses = new Set<string>()
const closing = new Set<string>()

export function isLegacyRelayPaneClosing(ptyId: string): boolean {
  return closing.has(ptyId)
}

export async function closeLegacyRelayBridgedPane(ptyId: string): Promise<void> {
  const api = window.api.legacyRelayBridge
  if (!api) {
    return
  }
  if (!window.api.ssh?.onBackendConnectionChanged) {
    await api.close({ ptyId }).catch(() => {})
    return
  }
  const at = backendEpoch
  closing.add(ptyId)
  pendingCloses.add(ptyId)
  try {
    await api.close({ ptyId })
    if (backendEpoch === at) {
      pendingCloses.delete(ptyId)
    }
  } catch {
    // The next backend must accept this close before we list its panes.
  }
}

export function legacyRelayBackendLost(): boolean {
  return backendLost
}

export function legacyRelayBackendEpoch(): number {
  return backendEpoch
}

function ensureSubscribed(): void {
  const api = typeof window === 'undefined' ? undefined : window.api?.legacyRelayBridge
  if (subscribed || !api) {
    return
  }
  subscribed = true
  const apply = (next: LegacyRelayBridgedPane[]): void => {
    const listed = Array.isArray(next) ? next : []
    let stillClosing: Set<string> | undefined
    if (closing.size) {
      stillClosing = new Set<string>()
      panes = []
      for (const pane of listed) {
        const id = pane.ptyId
        if (closing.has(id)) {
          stillClosing.add(id)
        } else {
          panes.push(pane)
        }
      }
    } else {
      panes = listed
    }
    for (const ptyId of claims.keys()) {
      if (!panes.some((pane) => pane.ptyId === ptyId)) {
        claims.delete(ptyId)
      }
    }
    listeners.notify()
    if (!backendLost && stillClosing) {
      for (const id of closing) {
        if (!pendingCloses.has(id) && !stillClosing.has(id)) {
          closing.delete(id)
        }
      }
    }
  }
  let generation = 0
  const list = (): Promise<void> => {
    const at = ++generation
    return api.listPanes().then(
      (next) => {
        if (at === generation) {
          apply(next)
        }
      },
      () => {}
    )
  }
  api.onPortReplaced?.(() => {
    if (!backendLost) {
      firstListing = list()
    }
  })
  api.onPanes((next) => {
    if (!backendLost) {
      generation++
      apply(next)
    }
  })
  window.api.ssh?.onBackendConnectionChanged?.((connected) => {
    if (!connected) {
      generation++
      backendEpoch++
      backendLost = true
      apply(panes.map((pane) => ({ ...pane, state: 'unverifiable' })))
    } else if (backendLost) {
      const at = backendEpoch
      firstListing = Promise.all([...pendingCloses].map(closeLegacyRelayBridgedPane)).then(() => {
        if (backendEpoch === at) {
          backendLost = false
          return list()
        }
        return undefined
      })
    }
  })
  firstListing = list()
}

/** Settles once main's first pane list arrived, so a close never reads the empty initial cache. */
export function legacyRelayBridgedPanesListed(): Promise<void> {
  ensureSubscribed()
  return firstListing
}

ensureSubscribed()

export function legacyRelayBridgedPane(ptyId: string): LegacyRelayBridgedPane | undefined {
  ensureSubscribed()
  return panes.find((pane) => pane.ptyId === ptyId)
}

/** The bridged panes in a runtime tab, and the leaf a `web-terminal-<tab::leaf>` id names. */
function bridgedPanesInTab(
  tabId: string,
  leafId: string | null | undefined
): { inTab: LegacyRelayBridgedPane[]; leaf: string | null } {
  ensureSubscribed()
  if (!window.api?.legacyRelayBridge) {
    return { inTab: [], leaf: null }
  }
  // A tab mirrored from the managed server is `web-terminal-<tab>` or `web-terminal-<tab::leaf>`;
  // the lease names the relay-era tab and leaf it carried over.
  const [hostTabId, hostLeafId] = toHostSessionTabId(tabId).split(HOST_TERMINAL_SURFACE_SEPARATOR)
  return {
    inTab: panes.filter((pane) => pane.tabId === hostTabId),
    leaf: hostLeafId ?? leafId ?? null
  }
}

/** The bridged pane a runtime pane's tab and leaf name, if main serves one. */
function bridgedPaneFor(
  tabId: string,
  leafId: string | null | undefined
): LegacyRelayBridgedPane | undefined {
  const { inTab, leaf } = bridgedPanesInTab(tabId, leafId)
  // A lease without a leaf names its tab's pane only when it is that tab's sole bridged terminal.
  return (
    inTab.find((pane) => pane.leafId === (leaf ?? '') || pane.leafId === leafId) ??
    (inTab.length === 1 && !inTab[0].leafId ? inTab[0] : undefined)
  )
}

/** Server activation could start a second shell in a bridged pane; without a leaf, any bridged pane in the tab can be chosen. */
export function isLegacyRelayBridgedTab(tabId: string, leafId?: string | null): boolean {
  const { inTab, leaf } = bridgedPanesInTab(tabId, leafId)
  return leaf === null ? inTab.length > 0 : bridgedPaneFor(tabId, leafId) !== undefined
}

/** Whether any pane in this tab is one the bridge serves. */
export function hasLegacyRelayBridgedPane(tabId: string): boolean {
  return bridgedPanesInTab(tabId, null).inTab.length > 0
}

/** Closing includes main’s bridged panes for the relay-era tab/leaf and any bridged PTY still bound to the tab. */
export function legacyRelayBridgedPtyIdsForClosingTab(
  tabId: string,
  boundPtyIds: readonly string[]
): string[] {
  const { inTab, leaf } = bridgedPanesInTab(tabId, null)
  const named =
    leaf === null ? inTab : [bridgedPaneFor(tabId, null)].filter((pane) => pane !== undefined)
  const ids = new Set(named.map((pane) => pane.ptyId))
  for (const ptyId of boundPtyIds) {
    if (panes.some((pane) => pane.ptyId === ptyId)) {
      ids.add(ptyId)
    }
  }
  return [...ids]
}

/** Reattach main’s bridged tab/leaf PTY, falling back to the pane’s earlier ssh: binding. */
export function legacyRelayBridgePtyIdForPane(args: {
  tabId: string
  leafId: string | null | undefined
  boundPtyId: string | null | undefined
}): string | null {
  if (!window.api?.legacyRelayBridge) {
    return null
  }
  const candidate =
    bridgedPaneFor(args.tabId, args.leafId)?.ptyId ??
    (args.boundPtyId && parseAppSshPtyId(args.boundPtyId) ? args.boundPtyId : null)
  if (!candidate) {
    return null
  }
  const claimant = paneClaimant(args.tabId, args.leafId)
  const holder = claims.get(candidate)
  if (holder && holder !== claimant) {
    return null
  }
  claims.set(candidate, claimant)
  return candidate
}

function paneClaimant(tabId: string, leafId: string | null | undefined): string {
  return `${tabId}\u0000${leafId ?? ''}`
}

/** Lets another pane (a converted row's) take a PTY this unmounting pane held. */
export function releaseLegacyRelayBridgePaneClaim(
  ptyId: string,
  tabId: string,
  leafId: string | null | undefined
): void {
  if (claims.get(ptyId) === paneClaimant(tabId, leafId)) {
    claims.delete(ptyId)
  }
}

/** The relay-era tabs holding a pane the bridge serves for this SSH target. */
export function legacyRelayBridgedTabIds(targetId: string): string[] {
  ensureSubscribed()
  return [...new Set(panes.filter((pane) => pane.targetId === targetId).map((p) => p.tabId))]
}

export const onLegacyRelayBridgedPanesChanged = listeners.subscribe
