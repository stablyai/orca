import type { BrowserWindow } from 'electron'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type {
  PluginShotAct,
  PluginShotActResult,
  PluginShotQuery
} from '#shared/plugins/view/plugin-shot-acts'
import type { PluginViewDrawnPanel } from '#shared/plugins/view/plugin-view-protocol'
import { openHiddenHelperWindow } from '../../browser/hidden-helper-window'
import { pluginFramePreferences } from '../../window/security/plugin-frame-guest-preferences'
import { restrictPluginFrameGuest } from '../panels/guest-isolation/plugin-frame-guest-policies'
import { withPluginShotSession } from '../panels/guest-isolation/plugin-frame-guest-sessions'
import {
  capturePluginPanelPng,
  pluginPanelCaptureRect,
  settlePluginFrameGuest
} from './plugin-view-capture'
import type { PluginViewPanelTarget } from './plugin-view-target'

const SHOT_WORLD = 1001
const PRESS_TIMEOUT_MS = 2000
const LOAD_TIMEOUT_MS = 5000

/** Only the query is supplied by the caller. No selectors or scripts from the CLI. */
function pressScript(query: PluginShotQuery, url: string): string {
  return `(() => {
    if (location.href !== ${JSON.stringify(url)}) return 'the panel navigated'
    const q = ${JSON.stringify(query)}
    const matches = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).filter(el =>
      el instanceof HTMLElement && !el.closest('a, [hidden], [inert], [aria-hidden="true"]') &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      el.offsetWidth > 0 && el.offsetHeight > 0 &&
      (!q.type || q.type.toLowerCase() === el.localName) &&
      (!q.role || q.role === (el.getAttribute('role') || 'button')) &&
      (!q.text || q.text === el.innerText.trim()) &&
      (!q.label || q.label === el.getAttribute('aria-label')) &&
      (!q.testId || q.testId === el.getAttribute('data-testid'))
    )
    if (matches.length !== 1) return 'expected one visible button or tab, found ' + matches.length
    const target = matches[0]
    if (target.matches(':disabled') || target.closest('[aria-disabled="true"]')) return 'the control is disabled'
    if (target.form && target.type !== 'button') return 'cannot submit or reset a form'
    target.click()
    return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))
  })()`
}

// Never send a click to a live guest. A show can race any final IPC, even within one frame.
export function beginHtmlShot(
  owner: BrowserWindow | null,
  windowShown: () => boolean,
  acts: readonly PluginShotAct[]
) {
  if (!owner || owner.isDestroyed() || windowShown()) {
    throw new Error('An HTML press requires a hidden or minimized window.')
  }
  let cancelled = false
  let preview: BrowserWindow | undefined
  const cancel = (): void => {
    cancelled = true
    if (preview && !preview.isDestroyed()) {
      preview.destroy()
    }
  }
  owner.on('show', cancel)
  owner.on('restore', cancel)
  owner.on('closed', cancel)
  const check = (): void => {
    if (cancelled || owner.isDestroyed() || windowShown() || preview?.isDestroyed()) {
      throw new Error('HTML capture cancelled because the window was shown or closed.')
    }
  }

  return {
    dispose() {
      owner.off('show', cancel)
      owner.off('restore', cancel)
      owner.off('closed', cancel)
      cancel()
    },
    async capture(panel: PluginViewPanelTarget, drawn: PluginViewDrawnPanel) {
      check()
      const url = drawn.guestUrl
      if (drawn.ui !== 'html' || !url || !drawn.settled || !drawn.guestRect) {
        throw new Error('Expected a loaded HTML panel for capture.')
      }
      const rect = drawn.guestRect
      const zoom = owner.webContents.getZoomFactor()
      const { width, height } = pluginPanelCaptureRect(rect, zoom)
      const bounds = owner.getContentBounds()
      if (width < 1 || height < 1 || width > bounds.width + 1 || height > bounds.height + 1) {
        throw new Error('Invalid HTML panel size for capture.')
      }
      const capture = await withPluginShotSession(
        panel.pluginKey,
        panel.panelId,
        url,
        async (session, frameKey) => {
          check()
          const shot = openHiddenHelperWindow(session, {
            paintWhenInitiallyHidden: true,
            focusable: false,
            skipTaskbar: true,
            useContentSize: true,
            width,
            height,
            webPreferences: {
              ...pluginFramePreferences(),
              offscreen: true,
              backgroundThrottling: false,
              zoomFactor: zoom,
              devTools: false
            }
          })
          preview = shot
          try {
            const guest = shot.webContents
            if (!guest.isOffscreen() || guest.session !== session || shot.isVisible()) {
              throw new Error('An isolated HTML capture is unavailable.')
            }
            restrictPluginFrameGuest(guest, frameKey)
            guest.setAudioMuted(true)
            shot.on('show', cancel)
            shot.on('restore', cancel)
            check()
            const loaded = await withTimeout(
              guest.loadURL(url).then(() => true),
              LOAD_TIMEOUT_MS,
              false
            )
            check()
            if (!loaded || guest.isDestroyed() || guest.getURL() !== url) {
              throw new Error('Could not load the isolated HTML panel.')
            }
            await settlePluginFrameGuest(guest)
            const actions = await pressInPreview(shot, url, acts, check)
            const image = await capturePluginPanelPng(guest, { ...rect, x: 0, y: 0 })
            check()
            return { image, actions }
          } finally {
            if (!shot.isDestroyed()) {
              shot.destroy()
            }
            preview = undefined
          }
        }
      )
      check()
      return capture
    }
  }
}

async function pressInPreview(
  preview: BrowserWindow,
  url: string,
  acts: readonly PluginShotAct[],
  check: () => void
): Promise<PluginShotActResult[]> {
  const guest = preview.webContents
  if (!guest.isOffscreen() || guest.session.isPersistent()) {
    throw new Error('HTML actions require a private offscreen preview.')
  }
  const results: PluginShotActResult[] = []
  for (const act of acts) {
    check()
    if (results.at(-1)?.ok === false) {
      results.push({ ok: false, error: 'not run: an earlier action failed' })
      continue
    }
    if (!('press' in act) || guest.isDestroyed() || guest.getURL() !== url) {
      throw new Error('HTML capture lost its target.')
    }
    const result = await withTimeout<unknown>(
      guest.executeJavaScriptInIsolatedWorld(
        SHOT_WORLD,
        [{ code: pressScript(act.press, url) }],
        false
      ),
      PRESS_TIMEOUT_MS,
      null
    )
    check()
    if (result !== true && typeof result !== 'string') {
      throw new Error('The isolated HTML press did not finish drawing.')
    }
    results.push(result === true ? { ok: true } : { ok: false, error: `press: ${result}` })
  }
  return results
}
