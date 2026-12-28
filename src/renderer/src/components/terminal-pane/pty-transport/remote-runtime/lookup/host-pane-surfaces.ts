import { latestTerminalRetirementProof } from '@/runtime/hosted-terminals/recovery/surfaces/web-session-terminal-orphan-recovery-surface-index'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'

/** The host closed this pane's surface for good (its process ended or it was closed); never reattach it. */
export type RetiredHostSurface = { retiredHandle: string; ptyId: string; incarnationId?: string }

/** Every terminal pane the host lists for a tab. */
export function hostTabSurfaces(
  snapshot: RuntimeMobileSessionTabsResult,
  hostTabId: string
): RuntimeMobileSessionTerminalClientTab[] {
  return snapshot.tabs.filter(
    (tab): tab is RuntimeMobileSessionTerminalClientTab =>
      tab.type === 'terminal' && (tab.parentTabId === hostTabId || tab.id === hostTabId)
  )
}

/** The same for one pane; without a leaf the pane is the whole tab. */
export function hostPaneSurfaces(
  snapshot: RuntimeMobileSessionTabsResult,
  hostTabId: string,
  leafId: string | undefined
): RuntimeMobileSessionTerminalClientTab[] {
  return hostTabSurfaces(snapshot, hostTabId).filter((tab) => !leafId || tab.leafId === leafId)
}

/** The terminal the pane can attach to now; without a leaf, the tab's active pane goes first. */
export function readyHostSurface(
  snapshot: RuntimeMobileSessionTabsResult,
  hostTabId: string,
  leafId: string | undefined
): { handle: string; incarnationId: string | null } | null {
  const ready = hostPaneSurfaces(snapshot, hostTabId, leafId).filter(
    (tab) => tab.status === 'ready' && tab.parentTabId === hostTabId
  )
  const pane = leafId ? ready[0] : (ready.find((tab) => tab.isActive) ?? ready[0])
  return pane?.status === 'ready'
    ? { handle: pane.terminal, incarnationId: pane.incarnationId ?? null }
    : null
}

/** The host's proof that the pane ended, unless it lists the pane again. */
export function retiredHostSurface(
  snapshot: RuntimeMobileSessionTabsResult,
  hostTabId: string,
  leafId: string | undefined,
  expectedHandle?: string
): RetiredHostSurface | null {
  if (!leafId || hostPaneSurfaces(snapshot, hostTabId, leafId).length > 0) {
    return null
  }
  const proof = latestTerminalRetirementProof(snapshot, { tabId: hostTabId, leafId })
  return proof && (!expectedHandle || proof.terminal === expectedHandle)
    ? { retiredHandle: proof.terminal, ptyId: proof.ptyId, incarnationId: proof.incarnationId }
    : null
}
