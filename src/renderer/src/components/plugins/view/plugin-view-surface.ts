import type { PluginViewDrawnPanel } from '../../../../../shared/plugins/view/plugin-view-protocol'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'

// Main samples the measured surface asynchronously, including blank-frame retries.
let measured: { owner: string; finish: () => boolean } | undefined

export function trackPluginSurface(
  owner: string,
  resolve: () => Element | null,
  rect: PluginViewDrawnPanel['rect']
): void {
  if (!usePluginViewCaptureStore.getState().owns(owner)) {
    return
  }
  measured?.finish()
  measured = { owner, finish: watchPluginSurface(resolve, rect) }
}

export function finishPluginSurface(captureId: string | undefined): boolean {
  if (!measured || (captureId !== undefined && measured.owner !== captureId)) {
    return false
  }
  const { owner, finish } = measured
  measured = undefined
  return finish() && usePluginViewCaptureStore.getState().owns(owner)
}

/** A move and return during capture is unsafe even when the final rectangle matches. */
function watchPluginSurface(
  resolve: () => Element | null,
  rect: PluginViewDrawnPanel['rect']
): () => boolean {
  const surface = resolve()
  if (!surface) {
    return () => false
  }
  const scale = window.devicePixelRatio
  let changed = false
  const check = (): void => {
    const current = surface.getBoundingClientRect()
    changed ||=
      !surface.isConnected ||
      window.devicePixelRatio !== scale ||
      current.x !== rect.x ||
      current.y !== rect.y ||
      current.width !== rect.width ||
      current.height !== rect.height
  }
  // A fixed-size iframe can extend under the sidebar even without moving.
  let visible = !(surface instanceof HTMLIFrameElement)
  const checkVisibility = (entries: IntersectionObserverEntry[]): void => {
    for (const entry of entries) {
      visible = entry.intersectionRatio === 1
      changed ||= !visible
    }
  }
  const visibility = visible ? null : new IntersectionObserver(checkVisibility, { threshold: 1 })
  visibility?.observe(surface)
  // A fully visible frame can move without resizing, then return before teardown.
  const checkPosition = (): void => {
    check()
    if (!changed) {
      frame = requestAnimationFrame(checkPosition)
    }
  }
  let frame = requestAnimationFrame(checkPosition)
  const sizes = new ResizeObserver(check)
  sizes.observe(surface)
  sizes.observe(document.documentElement)
  const changes = new MutationObserver(() => {
    changed = true
  })
  changes.observe(surface, { attributeFilter: ['data-plugin-panel-surface', 'src', 'srcdoc'] })
  const shell = surface.closest('[data-shell-card]')
  if (shell) {
    changes.observe(shell, { attributeFilter: ['data-bottom-sidebar'] })
  }
  return () => {
    cancelAnimationFrame(frame)
    checkVisibility(visibility?.takeRecords() ?? [])
    visibility?.disconnect()
    sizes.disconnect()
    changed ||= changes.takeRecords().length > 0
    changes.disconnect()
    check()
    return visible && !changed && resolve() === surface
  }
}
