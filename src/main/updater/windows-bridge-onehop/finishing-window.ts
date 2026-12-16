import { readFile } from 'node:fs/promises'
import { BrowserWindow, screen } from 'electron'
import installerIcon from '../../../../resources/build/icon.ico?asset'
import classicIcon from '../../../../resources/icon.png?asset'
import type { UiLanguage } from '../../../shared/i18n/ui-language'
import { mainI18n, setMainUiLanguage, translateMain } from '../../i18n/main-i18n'
import { showWindowWithoutStealingFocus } from '../../window/activation/foreground-activation-policy'
import { isQuittingForUpdate } from '../updater-service-slot'

export const FINISHING_UPDATE_WINDOW_TITLE = 'Orca Setup'

const WINDOW_WIDTH = 383
const WINDOW_HEIGHT = 154
// NSIS SpiderBanner sits ~5px below workArea vertical center on Windows 10/11.
const NSIS_CENTER_Y_OFFSET = 5

export type FinishingUpdatePhase = 'checking' | 'downloading' | 'installing'

export type FinishingUpdateWindowHandle = {
  show: () => void
  setProgress: (phase: FinishingUpdatePhase, percent: number | null) => void
  closeQuietly: () => void
}

function extractPngFromIco(ico: Buffer, preferredSize: number): Buffer | null {
  if (ico.length < 6 || ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) {
    return null
  }
  const count = ico.readUInt16LE(4)
  if (count <= 0 || ico.length < 6 + count * 16) {
    return null
  }
  let best: Buffer | null = null
  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16
    const width = ico[entryOffset] || 256
    const size = ico.readUInt32LE(entryOffset + 8)
    const offset = ico.readUInt32LE(entryOffset + 12)
    if (offset + size > ico.length || size < 8) {
      continue
    }
    const slice = ico.subarray(offset, offset + size)
    // Only PNG-encoded ICO entries (0x89 'P' 'N' 'G').
    if (slice[0] !== 0x89 || slice[1] !== 0x50 || slice[2] !== 0x4e || slice[3] !== 0x47) {
      continue
    }
    if (width === preferredSize) {
      return slice
    }
    if (!best) {
      best = slice
    }
  }
  return best
}

async function readInstallerIconDataUri(): Promise<string | null> {
  try {
    const ico = await readFile(installerIcon)
    const png = extractPngFromIco(ico, 64) ?? extractPngFromIco(ico, 32)
    if (png) {
      return `data:image/png;base64,${png.toString('base64')}`
    }
  } catch {
    // Fall back to classic PNG asset below.
  }
  try {
    const png = await readFile(classicIcon)
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    return null
  }
}

export function buildFinishingUpdateHtml(iconDataUri: string | null): string {
  const iconMarkup = iconDataUri
    ? `<img class="icon" src="${iconDataUri}" width="32" height="32" alt="">`
    : ''

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
<title>${FINISHING_UPDATE_WINDOW_TITLE}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: #f0f0f0; color: #000000; font-family: 'Segoe UI', Tahoma, system-ui, -apple-system, sans-serif; font-size: 11px; user-select: none; }
  main { display: flex; flex-direction: column; justify-content: space-between; width: 100%; height: 100%; padding: 16px 15px 13px 16px; }
  .header { display: flex; align-items: flex-start; gap: 12px; }
  .icon { flex: none; width: 32px; height: 32px; display: block; }
  .text-row { flex: 1; min-width: 0; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding-top: 1px; line-height: 14px; }
  #status { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #pct { flex: none; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .track { position: relative; width: 100%; height: 18px; background: #e6e6e6; border: 1px solid #bcbcbc; overflow: hidden; }
  .bar { position: absolute; top: 0; left: 0; bottom: 0; width: 0%; background: #06b025; transition: width 120ms linear; }
  .bar.indeterminate { width: 28%; background: linear-gradient(90deg, rgba(6, 176, 37, 0) 0%, #06b025 25%, #06b025 75%, rgba(6, 176, 37, 0) 100%); animation: marquee 1.5s linear infinite; transition: none; }
  @keyframes marquee { 0% { left: -28%; } 100% { left: 100%; } }
</style>
</head>
<body>
<main>
  <div class="header">
    ${iconMarkup}
    <div class="text-row">
      <span id="status"></span>
      <span id="pct"></span>
    </div>
  </div>
  <div class="track" role="progressbar" aria-valuemin="0" aria-valuemax="100">
    <div id="bar" class="bar indeterminate"></div>
  </div>
</main>
</body>
</html>`
}

function getCenteredNsisBounds(): { x?: number; y?: number } {
  try {
    const wa = screen.getPrimaryDisplay().workArea
    return {
      x: Math.round(wa.x + (wa.width - WINDOW_WIDTH) / 2),
      y: Math.round(wa.y + (wa.height - WINDOW_HEIGHT) / 2) + NSIS_CENTER_Y_OFFSET
    }
  } catch {
    return {}
  }
}

export function createFinishingUpdateWindow(language: UiLanguage): FinishingUpdateWindowHandle {
  const position = getCenteredNsisBounds()
  // Match NSIS "Orca Setup" dialog: 383x154 light frame, minimize enabled, maximize/close disabled,
  // and omit `icon` so Windows uses Orca.exe's native multi-res resources/build/icon.ico resource.
  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    ...(position.x !== undefined && position.y !== undefined ? position : { center: true }),
    resizable: false,
    minimizable: true,
    maximizable: false,
    closable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    show: false,
    title: FINISHING_UPDATE_WINDOW_TITLE,
    backgroundColor: '#f0f0f0',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: false
    }
  })

  win.setMenuBarVisibility(false)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })

  let loaded = false
  let readyToShow = false
  let wantShow = false
  let pendingUpdate: { phase: FinishingUpdatePhase; percent: number | null } | null = null
  let closingQuietly = false

  // Block Alt+F4 / WM_CLOSE while active, but never block app.quit() once update handoff commits.
  win.on('close', (event) => {
    if (!closingQuietly && !isQuittingForUpdate()) {
      event.preventDefault()
    }
  })

  const applyProgress = (phase: FinishingUpdatePhase, percent: number | null): void => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) {
      return
    }
    const clamped =
      percent !== null && Number.isFinite(percent)
        ? Math.max(0, Math.min(100, Math.round(percent)))
        : null
    try {
      // Taskbar progress: 2 is indeterminate in Electron; [0..1] is determinate.
      win.setProgressBar(clamped === null ? 2 : clamped / 100)
    } catch {
      // Ignore taskbar progress errors during teardown.
    }
    if (!loaded) {
      pendingUpdate = { phase, percent: clamped }
      return
    }
    const detail =
      phase === 'checking'
        ? translateMain('windowsBridge.checking', 'Checking for update, please wait...')
        : phase === 'downloading'
          ? translateMain('windowsBridge.downloading', 'Downloading update, please wait...')
          : translateMain('windowsBridge.installing', 'Installing… Orca will reopen in a moment')
    const script = `(() => {
      document.documentElement.lang = ${JSON.stringify(mainI18n.language)};
      const status = document.getElementById('status');
      const pct = document.getElementById('pct');
      const bar = document.getElementById('bar');
      if (status) status.textContent = ${JSON.stringify(detail)};
      if (pct) pct.textContent = ${JSON.stringify(clamped === null ? '' : `${clamped}%`)};
      if (bar) {
        if (${JSON.stringify(clamped === null)}) {
          bar.classList.add('indeterminate');
          bar.style.width = '';
        } else {
          bar.classList.remove('indeterminate');
          bar.style.width = ${JSON.stringify(`${clamped ?? 0}%`)};
        }
      }
    })();`
    void win.webContents.executeJavaScript(script).catch(() => {})
  }

  win.once('ready-to-show', () => {
    readyToShow = true
    if (wantShow && !closingQuietly && !win.isDestroyed()) {
      showWindowWithoutStealingFocus(win)
    }
  })

  win.webContents.once('did-finish-load', () => {
    loaded = true
    if (pendingUpdate) {
      const next = pendingUpdate
      pendingUpdate = null
      applyProgress(next.phase, next.percent)
    }
  })

  // The bridge precedes menu initialization. Load the language with the icon, off the updater path.
  void Promise.all([
    readInstallerIconDataUri(),
    setMainUiLanguage(language).catch((error) => {
      console.warn('[i18n] Could not localize the update window:', error)
    })
  ])
    .then(([iconDataUri]) => {
      if (win.isDestroyed()) {
        return
      }
      const html = buildFinishingUpdateHtml(iconDataUri)
      return win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    })
    .catch(() => {})

  return {
    show: () => {
      wantShow = true
      if (!closingQuietly && !win.isDestroyed() && (readyToShow || loaded)) {
        showWindowWithoutStealingFocus(win)
      }
    },
    setProgress: applyProgress,
    closeQuietly: () => {
      closingQuietly = true
      if (!win.isDestroyed()) {
        try {
          win.setProgressBar(-1)
        } catch {
          // Ignore progress clear errors during teardown.
        }
        win.destroy()
      }
    }
  }
}
