import { app, BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { handleElectronProxyLogin } from '../network/electron-proxy-credentials'
import { installElectronProxyRequestGuard } from '../network/electron-proxy-request-guard'
import {
  applyProxySettingsToSession,
  clearProxySessionCredentials,
  getProxySessionApplicationReadiness,
  isProxySessionRetired,
  retireProxySessionApplication
} from '../network/proxy-settings'

export class ExportTimeoutError extends Error {
  constructor(message = 'Export timed out') {
    super(message)
    this.name = 'ExportTimeoutError'
  }
}

const EXPORT_TIMEOUT_MS = 60_000
const activeExportSessions = new Set<Electron.Session>()

/** Reapply app proxy settings to every live PDF export partition without yielding before queuing. */
export async function applyProxyToPdfExportSessions(settings: NetworkProxySettings): Promise<void> {
  if (activeExportSessions.size === 0) {
    return
  }
  const results = await Promise.allSettled(
    Array.from(activeExportSessions, (exportSession) =>
      applyProxySettingsToSession(exportSession, settings).catch((error: unknown) => {
        if (isProxySessionRetired(exportSession)) {
          return
        }
        clearProxySessionCredentials(exportSession)
        throw error
      })
    )
  )
  const rejected = results.find((result) => result.status === 'rejected')
  if (rejected && rejected.status === 'rejected') {
    throw rejected.reason
  }
}

// Printing captures the current paint; wait for remote images and image-backed diagrams to load.
const WAIT_FOR_IMAGES_SCRIPT = `
new Promise((resolve) => {
  const imgs = Array.from(document.images || [])
  if (imgs.length === 0) { resolve(); return }
  let remaining = imgs.length
  const done = () => { remaining -= 1; if (remaining <= 0) resolve() }
  imgs.forEach((img) => {
    if (img.complete) { done(); return }
    img.addEventListener('load', done, { once: true })
    img.addEventListener('error', done, { once: true })
  })
})
`

/** Allow only the export temp HTML file itself and same-document `#anchor` fragments. */
export function isAllowedPdfExportNavigationUrl(
  rawUrl: string,
  tempPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  let targetUrl: URL
  try {
    targetUrl = new URL(rawUrl)
  } catch {
    return false
  }
  if (
    targetUrl.protocol !== 'file:' ||
    targetUrl.username !== '' ||
    targetUrl.password !== '' ||
    targetUrl.port !== '' ||
    targetUrl.search !== '' ||
    targetUrl.pathname.endsWith('/')
  ) {
    return false
  }
  // Reject bare trailing `?` queries (e.g. `doc.html?` or `doc.html?#anchor`) where URL.search is empty.
  const hashIndex = targetUrl.href.indexOf('#')
  const hrefWithoutHash = hashIndex === -1 ? targetUrl.href : targetUrl.href.slice(0, hashIndex)
  if (hrefWithoutHash.includes('?')) {
    return false
  }

  const isWindows = platform === 'win32'
  const pathApi = isWindows ? path.win32 : path.posix
  if (!pathApi.isAbsolute(tempPath)) {
    return false
  }
  const expectedPath = pathApi.resolve(tempPath)
  try {
    const expectedUrl = pathToFileURL(expectedPath, { windows: isWindows })
    if (targetUrl.hostname !== expectedUrl.hostname) {
      return false
    }
    const targetPath = pathApi.resolve(fileURLToPath(targetUrl, { windows: isWindows }))
    return isWindows
      ? targetPath.toLowerCase() === expectedPath.toLowerCase()
      : targetPath === expectedPath
  } catch {
    return false
  }
}

export async function htmlToPdf(html: string, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted()
  const tempDir = app.getPath('temp')
  const tempPath = path.join(tempDir, `orca-export-${randomUUID()}.html`)

  // Exclusive creation prevents writing through pre-seated symlinks; EEXIST paths belong to someone else.
  try {
    await writeFile(tempPath, html, {
      encoding: 'utf-8',
      flag: 'wx',
      ...(signal ? { signal } : {})
    })
  } catch (error) {
    if (isAlreadyExists(error)) {
      throw error
    }
    await removeOwnTempDocument(tempPath)
    throw error
  }

  try {
    signal?.throwIfAborted()
    const win = new BrowserWindow({
      show: false,
      paintWhenInitiallyHidden: false,
      webPreferences: {
        // Ephemeral in-memory partition (no `persist:` prefix) isolates cookies and cache from the default session.
        partition: `orca-export-${randomUUID()}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Image readiness probes and exported scripts/SVGs need JavaScript within the sandboxed, isolated renderer.
        javascript: true
      }
    })

    const exportSession = win.webContents.session
    let timer: NodeJS.Timeout | undefined
    let removeAbortListener: (() => void) | undefined
    let removeLoadListeners: (() => void) | undefined
    let removeWindowGuards: (() => void) | undefined

    try {
      // Isolated partitions do not inherit the default session's deny-by-default permission policy or proxy barrier.
      exportSession.setPermissionRequestHandler((_contents, _permission, callback) =>
        callback(false)
      )
      exportSession.setPermissionCheckHandler(() => false)
      // Exempt only this export's temp HTML document from proxy gating so offline exports stay unblocked while network requests remain fail-closed.
      installElectronProxyRequestGuard(exportSession, {
        shouldBypass: (url) => isAllowedPdfExportNavigationUrl(url, tempPath)
      })
      activeExportSessions.add(exportSession)
      const initialProxySettings = readNetworkProxySettings() ?? {}
      // Start synchronously so the request guard holds outbound traffic before the first await.
      void applyProxySettingsToSession(exportSession, initialProxySettings).then(
        () => undefined,
        () => {
          if (!isProxySessionRetired(exportSession)) {
            clearProxySessionCredentials(exportSession)
            console.warn('[export] failed to apply network proxy settings to PDF export session')
          }
        }
      )

      const handleProxyLogin = (
        event: Electron.Event,
        details: Electron.AuthenticationResponseDetails,
        authInfo: Electron.AuthInfo,
        callback: (username?: string, password?: string) => void
      ): void => {
        if (!event.defaultPrevented) {
          handleElectronProxyLogin(event, win.webContents, details, authInfo, callback)
        }
      }
      // Block popups and any navigation/redirect away from this export's temp HTML document before loading.
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      const guardNavigation = (event: Electron.Event, url: string): void => {
        if (!isAllowedPdfExportNavigationUrl(url, tempPath)) {
          event.preventDefault()
        }
      }
      // will-navigate excludes subframes, so guard them separately.
      const guardFrameNavigation = (details: {
        isMainFrame: boolean
        url: string
        preventDefault: () => void
      }): void => {
        if (!details.isMainFrame && !isAllowedPdfExportNavigationUrl(details.url, tempPath)) {
          details.preventDefault()
        }
      }
      win.webContents.on('login', handleProxyLogin)
      win.webContents.on('will-navigate', guardNavigation)
      win.webContents.on('will-redirect', guardNavigation)
      win.webContents.on('will-frame-navigate', guardFrameNavigation)
      removeWindowGuards = () => {
        if (win.isDestroyed() || win.webContents.isDestroyed()) {
          return
        }
        win.webContents.off('login', handleProxyLogin)
        win.webContents.off('will-navigate', guardNavigation)
        win.webContents.off('will-redirect', guardNavigation)
        win.webContents.off('will-frame-navigate', guardFrameNavigation)
      }

      const abortPromise = new Promise<never>((_resolve, reject) => {
        if (!signal) {
          return
        }
        const abort = (): void => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        removeAbortListener = () => signal.removeEventListener('abort', abort)
        if (signal.aborted) {
          abort()
        }
      })
      // Bound loading too: a non-yielding document script never fires load completion or failure.
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ExportTimeoutError()), EXPORT_TIMEOUT_MS)
      })

      const loadAndPrint = (async (): Promise<Buffer> => {
        signal?.throwIfAborted()
        const loadPromise = new Promise<void>((resolve, reject) => {
          const finish = (): void => resolve()
          const fail = (
            _event: Electron.Event,
            errorCode: number,
            errorDescription: string
          ): void => {
            reject(new Error(`Failed to load export document: ${errorDescription} (${errorCode})`))
          }
          win.webContents.once('did-finish-load', finish)
          win.webContents.once('did-fail-load', fail)
          removeLoadListeners = () => {
            if (win.isDestroyed() || win.webContents.isDestroyed()) {
              return
            }
            win.webContents.removeListener('did-finish-load', finish)
            win.webContents.removeListener('did-fail-load', fail)
          }
        })

        await Promise.all([win.loadFile(tempPath), loadPromise])
        signal?.throwIfAborted()
        await win.webContents.mainFrame.executeJavaScript(WAIT_FOR_IMAGES_SCRIPT, true)
        signal?.throwIfAborted()
        return win.webContents.printToPDF({
          printBackground: true,
          pageSize: 'A4',
          margins: { top: 0.75, bottom: 0.75, left: 0.75, right: 0.75 }
        })
      })()

      return await Promise.race([loadAndPrint, timeoutPromise, abortPromise])
    } finally {
      activeExportSessions.delete(exportSession)
      removeAbortListener?.()
      removeLoadListeners?.()
      removeWindowGuards?.()
      if (timer) {
        clearTimeout(timer)
      }
      try {
        if (!win.isDestroyed()) {
          win.destroy()
        }
      } finally {
        const waitForRetirement =
          typeof getProxySessionApplicationReadiness(exportSession) === 'boolean'
        await cleanupExportSession(exportSession, waitForRetirement)
      }
    }
  } finally {
    await removeOwnTempDocument(tempPath)
  }
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

// unlink removes the entry without following a symlink swapped in by another process.
async function removeOwnTempDocument(tempPath: string): Promise<void> {
  try {
    await unlink(tempPath)
  } catch {
    // Best-effort temp cleanup must not turn successful export into failure.
  }
}

async function cleanupExportSession(
  exportSession: Electron.Session,
  waitForRetirement: boolean
): Promise<void> {
  try {
    const retirement = retireProxySessionApplication(exportSession).catch(() => undefined)
    if (waitForRetirement) {
      await retirement
    }
  } catch {
    // Best-effort proxy teardown must not mask export results or errors.
  }
  try {
    await Promise.allSettled([exportSession.clearStorageData(), exportSession.clearCache()])
  } catch {
    // Best-effort session cleanup must not turn successful export into failure.
  }
}
