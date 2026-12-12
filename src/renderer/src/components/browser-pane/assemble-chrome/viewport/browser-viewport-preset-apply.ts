import { useAppStore } from '@/store/index'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import type { BrowserViewportPresetId } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserViewportPresetToOverride,
  getBrowserViewportPreset
} from '../../../../../../shared/browser/guest-lifecycle/browser-viewport-presets'
import { setBrowserPageAgentViewport } from '../../host-guest/viewport/browser-page-agent-viewport'
import { reportBrowserPageViewportScrollState } from '../../host-guest/viewport/browser-page-viewport-load-reapply'
import type { BrowserAgentViewportEvent } from '../../../../../../shared/browser/automation/browser-agent-activity-contract'

/** The user's pick replaces an agent's viewport (main drops it and tells the mirror); null is Default. */
export function applyBrowserViewportPreset(
  browserPageId: string,
  nextId: BrowserViewportPresetId | null
): void {
  // Main drops its copy too; clearing the mirror now keeps the box from flashing the old size.
  setBrowserPageAgentViewport(browserPageId, null)
  useAppStore.getState().setBrowserPageViewportPreset(browserPageId, nextId)
  const preset = getBrowserViewportPreset(nextId)
  const override = preset ? browserViewportPresetToOverride(preset) : null
  void window.api.browser
    .setViewportOverride({ browserPageId, override })
    .then(() => reportBrowserPageViewportScrollState(browserPageId))
    .catch(() => {})
}

/** Mirrors main, the agent size's only owner; a closed page's late event leaves nothing behind. */
function applyBrowserAgentViewportEvent({
  browserPageId,
  override
}: BrowserAgentViewportEvent): void {
  const exists = findPage(useAppStore.getState().browserPagesByWorkspace, browserPageId) !== null
  setBrowserPageAgentViewport(browserPageId, override && exists ? override : null)
}

/** Keeps this window's mirror of main's agent sizes; main resends them on each load's reapply. */
export function mirrorBrowserAgentViewports(): () => void {
  return window.api.browser.onAgentViewportApplied?.(applyBrowserAgentViewportEvent) ?? (() => {})
}
