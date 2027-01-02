import { nativeImage, type NativeImage, type WebContents } from 'electron'
import { mainI18n, translateMain } from '../i18n/main-i18n'
import {
  type AppWindowEntry,
  fullAppWindows,
  isAppWindowRendererCrashed,
  onAppWindowsChanged
} from '../window/app-window-registry'

const TASKBAR_BADGE_WORLD_ID = 1_215

// Runs in an isolated world of a full app window, with no preload or page dependencies.
function drawBadge(label: string): ArrayBuffer {
  const ctx = new OffscreenCanvas(64, 64).getContext('2d')!
  ctx.fillStyle = '#d13438'
  ctx.arc(32, 32, 32, 0, Math.PI * 2)
  ctx.fill()
  const size = label.length === 1 ? 48 : label.length === 2 ? 40 : 28
  ctx.font = `600 ${size}px "Segoe UI"`
  ctx.fillStyle = 'white'
  const bounds = ctx.measureText(label)
  const x = 32 + (bounds.actualBoundingBoxLeft - bounds.actualBoundingBoxRight) / 2
  const y = 32 + (bounds.actualBoundingBoxAscent - bounds.actualBoundingBoxDescent) / 2
  ctx.fillText(label, x, y)
  return ctx.getImageData(0, 0, 64, 64).data.buffer
}

async function renderBadge(contents: WebContents, label: string): Promise<NativeImage | null> {
  const code = `(${drawBadge.toString()})(${JSON.stringify(label)})`
  const pixels: unknown = await contents.executeJavaScriptInIsolatedWorld(TASKBAR_BADGE_WORLD_ID, [
    { code }
  ])
  if (!(pixels instanceof ArrayBuffer) || pixels.byteLength !== 64 * 64 * 4) {
    return null
  }
  // Canvas returns straight RGBA. Electron expects premultiplied BGRA on Windows.
  const bitmap = Buffer.from(pixels)
  for (let i = 0; i < bitmap.length; i += 4) {
    const alpha = bitmap[i + 3] / 255
    const red = bitmap[i]
    bitmap[i] = Math.round(bitmap[i + 2] * alpha)
    bitmap[i + 1] = Math.round(bitmap[i + 1] * alpha)
    bitmap[i + 2] = Math.round(red * alpha)
  }
  return nativeImage.createFromBitmap(bitmap, { width: 64, height: 64 })
}

export function setTaskbarBadge(label: string): (() => void) | null {
  if (!label) {
    for (const { window } of fullAppWindows()) {
      window.setOverlayIcon(null, '')
    }
    return null
  }

  let active = true
  let icon: NativeImage | null = null
  let pending: NodeJS.Immediate | undefined
  const refresh = async (): Promise<void> => {
    for (const entry of fullAppWindows()) {
      if (!active || icon) {
        break
      }
      if (
        entry.window.isDestroyed() ||
        entry.window.webContents.isDestroyed() ||
        isAppWindowRendererCrashed(entry)
      ) {
        continue
      }
      const contents = entry.window.webContents
      if (!contents.getURL() || contents.isLoadingMainFrame()) {
        continue
      }
      // A window can close or reload during drawing. Try another live renderer.
      const rendered = await renderBadge(contents, label).catch(() => null)
      icon ??= rendered
    }
    if (!active || !icon) {
      return
    }
    const title = translateMain(
      'settings.notifications.dockUnreadBadge.taskbarLabel',
      'Unread count on taskbar icon'
    )
    for (const { window } of fullAppWindows()) {
      window.setOverlayIcon(icon, `${title}: ${label}`)
    }
  }
  const schedule = (): void => {
    pending ??= setImmediate(() => {
      pending = undefined
      void refresh()
    })
  }
  const watch = ({ window }: AppWindowEntry): void => {
    window.on('show', schedule)
    window.webContents.on('did-finish-load', schedule)
  }
  fullAppWindows().forEach(watch)
  const unsubscribe = onAppWindowsChanged(({ type, entry }) => {
    if (entry.trust !== 'full') {
      return
    }
    if (type === 'registered') {
      watch(entry)
    } else if (!icon) {
      schedule()
    }
  })
  mainI18n.on('languageChanged', schedule)
  schedule()
  return () => {
    active = false
    clearImmediate(pending)
    unsubscribe()
    mainI18n.off('languageChanged', schedule)
    for (const { window } of fullAppWindows()) {
      window.off('show', schedule)
      window.webContents.off('did-finish-load', schedule)
    }
  }
}
