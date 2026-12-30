import type { RefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readBrowserGuestId } from '@/lib/browser/guest/browser-guest-id'
import { useAppStore } from '@/store/index'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import type { BrowserViewportPresetId } from '#shared/browser/workspaces/browser-workspace-types'
import {
  browserViewportPresetToOverride,
  getBrowserViewportPreset
} from '#shared/browser/guest-lifecycle/browser-viewport-presets'
import { setBrowserPageAgentViewport } from '@/lib/browser/guest/browser-page-agent-viewport'
import { reportBrowserPageViewportScrollState } from '../../host-guest/viewport/browser-page-viewport-load-reapply'
import type { BrowserAgentViewportEvent } from '#shared/browser/automation/browser-agent-activity-contract'

/** The user's pick replaces an agent's viewport (main drops it and tells the mirror); null is Default. */
export function applyBrowserViewportPreset(
  browserPageId: string,
  nextId: BrowserViewportPresetId | null,
  webviewRef: RefObject<Electron.WebviewTag | null>
): void {
  setBrowserPageAgentViewport(browserPageId, null)
  useAppStore.getState().setBrowserPageViewportPreset(browserPageId, nextId)
  const preset = getBrowserViewportPreset(nextId)
  const override = preset ? browserViewportPresetToOverride(preset) : null
  const webContentsId = webviewRef.current && readBrowserGuestId(webviewRef.current)
  void window.api.browser
    .setViewportOverride({ browserPageId, override })
    .then((applied) => {
      reportBrowserPageViewportScrollState(browserPageId)
      return applied
    })
    .catch(() => false)
    .then(async (applied) => {
      if (!applied && (await presetShouldHaveApplied(browserPageId, nextId, webContentsId))) {
        toast.error(
          translate(
            'browser.toolbar.viewportFailed',
            "Couldn't change the page size. Reload the page to try again."
          )
        )
      }
    })
}

/** False for a page without a guest or with a new one, as its load applies the preset, and after a newer pick. */
async function presetShouldHaveApplied(
  browserPageId: string,
  presetId: BrowserViewportPresetId | null,
  webContentsId: number | null
): Promise<boolean> {
  if (webContentsId === null) {
    return false
  }
  const registered = await window.api.browser
    .isGuestRegistered({ browserPageId, webContentsId })
    .catch(() => false)
  // Read last, so a pick made during the check above counts.
  const page = findPage(useAppStore.getState().browserPagesByWorkspace, browserPageId)
  return registered && (page?.viewportPresetId ?? null) === presetId
}

/** Mirrors main, the agent size's only owner; a closed page's late event leaves nothing behind. */
function applyBrowserAgentViewportEvent({
  browserPageId,
  override
}: BrowserAgentViewportEvent): void {
  const exists = override && findPage(useAppStore.getState().browserPagesByWorkspace, browserPageId)
  setBrowserPageAgentViewport(browserPageId, exists ? override : null)
}

/** Keeps this window's mirror of main's agent sizes; main resends them on each load's reapply. */
export function mirrorBrowserAgentViewports(): () => void {
  return window.api.browser.onAgentViewportApplied?.(applyBrowserAgentViewportEvent) ?? (() => {})
}
