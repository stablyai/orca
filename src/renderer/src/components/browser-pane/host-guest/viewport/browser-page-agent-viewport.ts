import { useSyncExternalStore } from 'react'
import type { BrowserViewportOverride } from '../../../../../../shared/browser/workspaces/browser-workspace-types'

// An agent's viewport holds across loads and pane remounts until a user's viewport pick or the page's close clears it.
const agentViewports = new Map<string, BrowserViewportOverride>()
const listeners = new Set<(browserPageId: string) => void>()

export function getBrowserPageAgentViewport(browserPageId: string): BrowserViewportOverride | null {
  return agentViewports.get(browserPageId) ?? null
}

/** An agent's viewport sizes the page box ahead of the user's preset; returns whether it changed. */
export function setBrowserPageAgentViewport(
  browserPageId: string,
  override: BrowserViewportOverride | null
): boolean {
  const existing = agentViewports.get(browserPageId)
  if (override === null) {
    if (!existing) {
      return false
    }
    agentViewports.delete(browserPageId)
  } else {
    if (
      existing &&
      existing.width === override.width &&
      existing.height === override.height &&
      existing.deviceScaleFactor === override.deviceScaleFactor &&
      existing.mobile === override.mobile
    ) {
      return false
    }
    agentViewports.set(browserPageId, override)
  }
  for (const listener of listeners) {
    listener(browserPageId)
  }
  return true
}

export function subscribeBrowserPageAgentViewports(
  listener: (browserPageId: string) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** A preset or an agent's viewport fixes the page's size, so the page box no longer follows the pane. */
export function useHasFixedPageViewport(browserPageId: string, presetId?: string | null): boolean {
  return useBrowserPageAgentViewport(browserPageId) !== null || Boolean(presetId)
}

export function useBrowserPageAgentViewport(browserPageId: string): BrowserViewportOverride | null {
  return useSyncExternalStore(subscribeBrowserPageAgentViewports, () =>
    getBrowserPageAgentViewport(browserPageId)
  )
}
