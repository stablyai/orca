import { readFile } from 'node:fs/promises'
import { BrowserWindow } from 'electron'
import classicIcon from '../../../../resources/icon.png?asset'
import { showWindowWithoutStealingFocus } from '../../window/activation/foreground-activation-policy'

export const FINISHING_UPDATE_WINDOW_TITLE = 'Orca Setup'

export type FinishingUpdateWindowHandle = {
  show: () => void
  setProgress: (detail: string, percent: number | null) => void
  onUserClosed: (listener: () => void) => void
  clearUserClosedListener: () => void
  closeQuietly: () => void
}

export function buildFinishingUpdateHtml(iconDataUri: string | null): string {
  const iconMarkup = iconDataUri
    ? `<img class="icon" src="${iconDataUri}" width="32" height="32" alt="">`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
<title>${FINISHING_UPDATE_WINDOW_TITLE}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #f0f0f0;
    color: #000000;
    font-family: 'Segoe UI', Tahoma, system-ui, -apple-system, sans-serif;
    font-size: 12px;
    user-select: none;
  }
  main {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: 100%;
    height: 100%;
    padding: 16px 15px 13px 16px;
  }
  .header {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }
  .icon {
    flex: none;
    width: 32px;
    height: 32px;
    display: block;
  }
  .text-row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding-top: 1px;
    line-height: 16px;
  }
  #status {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  #pct {
    flex: none;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .track {
    position: relative;
    width: 100%;
    height: 18px;
    background: #e6e6e6;
    border: 1px solid #bcbcbc;
    overflow: hidden;
  }
  .bar {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: 0%;
    background: #06b025;
    transition: width 120ms linear;
  }
  .bar.indeterminate {
    width: 28%;
    background: linear-gradient(90deg, rgba(6, 176, 37, 0) 0%, #06b025 25%, #06b025 75%, rgba(6, 176, 37, 0) 100%);
    animation: marquee 1.5s linear infinite;
    transition: none;
  }
  @keyframes marquee {
    0% { left: -28%; }
    100% { left: 100%; }
  }
</style>
</head>
<body>
<main>
  <div class="header">
    ${iconMarkup}
    <div class="text-row">
      <span id="status">Checking for update, please wait...</span>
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

export function createFinishingUpdateWindow(): FinishingUpdateWindowHandle {
  // Match the NSIS one-click "Orca Setup" progress dialog (381x127 body, ~383x154 frame, always light).
  const win = new BrowserWindow({
    width: 381,
    height: 127,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    center: true,
    show: false,
    title: FINISHING_UPDATE_WINDOW_TITLE,
    icon: classicIcon,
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
  let pendingUpdate: { detail: string; percent: number | null } | null = null
  let userClosedListener: (() => void) | null = null
  let closingQuietly = false

  const applyProgress = (detail: string, percent: number | null): void => {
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
      pendingUpdate = { detail, percent: clamped }
      return
    }
    const script = `(() => {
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
      applyProgress(next.detail, next.percent)
    }
  })

  win.on('closed', () => {
    if (!closingQuietly) {
      const listener = userClosedListener
      userClosedListener = null
      listener?.()
    }
  })

  void readFile(classicIcon)
    .then((buf) => `data:image/png;base64,${buf.toString('base64')}`)
    .catch(() => null)
    .then((iconDataUri) => {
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
    setProgress: (detail, percent) => {
      applyProgress(detail, percent)
    },
    onUserClosed: (listener) => {
      userClosedListener = listener
    },
    clearUserClosedListener: () => {
      userClosedListener = null
    },
    closeQuietly: () => {
      closingQuietly = true
      userClosedListener = null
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
