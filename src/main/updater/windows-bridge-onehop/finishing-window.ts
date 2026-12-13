import { BrowserWindow, nativeTheme } from 'electron'
import { showWindowWithoutStealingFocus } from '../../window/activation/foreground-activation-policy'
import { getAppIconPath } from '../../window/desktop-integration/app-icon'

export const FINISHING_UPDATE_WINDOW_TITLE = 'Finishing update…'

export type FinishingUpdateWindowHandle = {
  show: () => void
  setProgress: (detail: string, percent: number | null) => void
  onUserClosed: (listener: () => void) => void
  clearUserClosedListener: () => void
  closeQuietly: () => void
}

function buildFinishingUpdateHtml(dark: boolean): string {
  const bg = dark ? '#0a0a0a' : '#ffffff'
  const fg = dark ? '#fafafa' : '#0a0a0a'
  const muted = dark ? '#a1a1aa' : '#71717a'
  const track = dark ? '#27272a' : '#e4e4e7'
  const fill = dark ? '#fafafa' : '#18181b'

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<title>${FINISHING_UPDATE_WINDOW_TITLE}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: ${bg};
    color: ${fg};
    font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }
  main {
    display: flex;
    flex-direction: column;
    justify-content: center;
    height: 100%;
    padding: 20px 24px;
    gap: 10px;
  }
  h1 {
    font-size: 14px;
    font-weight: 600;
    line-height: 1.35;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
    color: ${muted};
    line-height: 1.4;
  }
  .track {
    position: relative;
    width: 100%;
    height: 5px;
    border-radius: 999px;
    background: ${track};
    overflow: hidden;
  }
  .bar {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: 35%;
    border-radius: 999px;
    background: ${fill};
    transition: width 120ms linear;
  }
  .bar.indeterminate {
    animation: slide 1.4s ease-in-out infinite;
  }
  @keyframes slide {
    0% { transform: translateX(-100%); }
    50% { transform: translateX(140%); }
    100% { transform: translateX(300%); }
  }
</style>
</head>
<body>
<main>
  <h1>${FINISHING_UPDATE_WINDOW_TITLE}</h1>
  <div class="row">
    <span id="status">Checking for update…</span>
    <span id="pct"></span>
  </div>
  <div class="track" role="progressbar" aria-valuemin="0" aria-valuemax="100">
    <div id="bar" class="bar indeterminate"></div>
  </div>
</main>
</body>
</html>`
}

export function createFinishingUpdateWindow(options?: {
  appIcon?: Parameters<typeof getAppIconPath>[0]
}): FinishingUpdateWindowHandle {
  const dark = nativeTheme.shouldUseDarkColors
  const iconPath = getAppIconPath(options?.appIcon)
  const win = new BrowserWindow({
    width: 380,
    height: 152,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    center: true,
    show: false,
    title: FINISHING_UPDATE_WINDOW_TITLE,
    backgroundColor: dark ? '#0a0a0a' : '#ffffff',
    ...(iconPath ? { icon: iconPath } : {}),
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
          bar.style.width = '35%';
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

  const html = buildFinishingUpdateHtml(dark)
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {})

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
