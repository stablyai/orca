import { reportBrowserPageFitScale } from '@/lib/browser/guest/browser-page-fit-scale-report'
import type { BrowserViewportPresetId } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserViewportPresetToOverride,
  getBrowserViewportPreset
} from '../../../../../../shared/browser/guest-lifecycle/browser-viewport-presets'
import {
  getBrowserPageViewportContainer,
  readBrowserPageViewportScrollState,
  setBrowserPageViewportPresetSize
} from '@/lib/browser/guest/browser-page-viewport'

/** CDP viewport overrides don't survive cross-origin nav, so a local page reapplies its own on dom-ready. */
export function reapplyBrowserPageViewportOnLoad(
  browserPageId: string,
  presetId: BrowserViewportPresetId | null
): void {
  const content = getBrowserPageViewportContainer(browserPageId)?.querySelector<HTMLElement>(
    '[data-browser-page-content]'
  )
  if (content) {
    reportBrowserPageFitScale(content)
  }
  const preset = getBrowserViewportPreset(presetId)
  setBrowserPageViewportPresetSize(
    browserPageId,
    preset ? { width: preset.width, height: preset.height } : null
  )
  // Reapply even null so CDP matches the page; setDeviceMetricsOverride outlives same-origin nav.
  // Main swaps in an agent's viewport, which outranks the preset as it does for the page box.
  void window.api.browser
    .setViewportOverride({
      browserPageId,
      override: preset ? browserViewportPresetToOverride(preset) : null,
      reapplyOnLoad: true
    })
    .then(() => reportBrowserPageViewportScrollState(browserPageId))
    .catch(() => {})
}

/** Main drops wheel bounds on every override, and a same-size one resizes nothing that would re-report them. */
export function reportBrowserPageViewportScrollState(browserPageId: string): void {
  const scroller = getBrowserPageViewportContainer(browserPageId)?.querySelector<HTMLElement>(
    '[data-browser-page-scroller]'
  )
  if (scroller?.isConnected) {
    window.api.browser.reportViewportScrollState?.({
      browserPageId,
      state: readBrowserPageViewportScrollState(scroller)
    })
  }
}
