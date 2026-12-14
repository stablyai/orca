import {
  ipcMain,
  nativeImage,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { mainI18n, translateMain } from '../i18n/main-i18n'
import { fullAppWindows } from '../window/app-window-registry'

// A 3×5 numeral stays legible on the taskbar's 16px overlay, including at 100% scaling.
const digits = [
  '111101101101111',
  '010110010010111',
  '111001111100111',
  '111001111001111',
  '101101111001001',
  '111100111001111',
  '111100111101111',
  '111001010010010',
  '111101111101111',
  '111101111001111'
]

const applied = new WeakMap<BrowserWindow, { count: number; description: string }>()

export function registerUnreadTaskbarBadgeHandler(
  isTrustedMainFrame: (event: IpcMainInvokeEvent) => boolean,
  resolveWindow: (sender: WebContents) => BrowserWindow | null
): void {
  ipcMain.handle('app:setUnreadTaskbarBadgeCount', (event, count: number) => {
    const window = isTrustedMainFrame(event) ? resolveWindow(event.sender) : null
    if (window) {
      setUnreadTaskbarBadgeCount(window, count)
    }
  })
  if (process.platform === 'win32') {
    mainI18n.on('languageChanged', () => {
      for (const { window } of fullAppWindows()) {
        const count = applied.get(window)?.count
        if (count) {
          setUnreadTaskbarBadgeCount(window, count)
        }
      }
    })
  }
}

export function setUnreadTaskbarBadgeCount(window: BrowserWindow, count: number): void {
  if (process.platform !== 'win32' || window.isDestroyed()) {
    return
  }
  const value = Number.isSafeInteger(count) && count > 0 ? count : 0
  const description = value
    ? translateMain(
        'auto.components.activity.ActivityTitlebarControls.unreadCount',
        '{{count}} unread',
        { count: value, defaultValue_one: '{{count}} unread' }
      )
    : ''
  const before = applied.get(window)
  if (before?.count === value && before.description === description) {
    return
  }
  window.setOverlayIcon(value ? drawCount(String(value)) : null, description)
  applied.set(window, { count: value, description })
}

function drawCount(label: string): Electron.NativeImage {
  const columns = label.length * 4 - 1
  const size = Math.max(16, columns + 2)
  const scaleX = label.length === 1 ? 3 : label.length === 2 ? 2 : 1
  const scaleY = Math.floor(size / 7)
  const left = Math.floor((size - columns * scaleX) / 2)
  const top = Math.floor((size - 5 * scaleY) / 2)
  const bitmap = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Rounded corners leave the full center width for two- and three-digit labels.
      const corner = Math.hypot(Math.max(0, 3 - x, x - size + 4), Math.max(0, 3 - y, y - size + 4))
      if (corner > 3.5) {
        continue
      }
      const col = Math.floor((x - left) / scaleX)
      const row = Math.floor((y - top) / scaleY)
      const glyph = digits[Number(label[Math.floor(col / 4)])]
      const ink = glyph && row >= 0 && row < 5 && col % 4 < 3 && glyph[row * 3 + (col % 4)] === '1'
      const edge = x === 0 || x === size - 1 || y === 0 || y === size - 1 || corner > 2.5
      const offset = (y * size + x) * 4
      bitmap.fill(ink ? 255 : edge ? 125 : 48, offset, offset + 3)
      bitmap[offset + 3] = 255
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width: size, height: size })
}
