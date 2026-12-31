import { app } from 'electron'
import { constants as fsConstants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, open, readdir, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcess, spawnProcess } from '@orca/process-host'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { ensureInertHtmlDocument } from '#shared/markdown/inert-html-frame-head'
import {
  LINUX_OPEN_PATH_SETTLE_BOUND_MS,
  openPathWithSystemDefault
} from '../system-default-open-path'
import { openHtmlFragmentInSystemBrowser } from './open-html-fragment-in-system-browser'

const HTML_PREVIEW_DIR_NAME = 'html-previews'
const FALLBACK_TEMP_DIR_PREFIX = 'orca-html-previews'
const PREVIEW_DIR_PREFIX = 'preview-'
const PREVIEW_FILE_NAME = 'preview.html'
export const MAX_HTML_PREVIEW_BYTES = 2 * 1024 * 1024
const MAX_KEPT_PREVIEW_DIRS = 16
const STALE_PREVIEW_MAX_AGE_MS = 60 * 60 * 1000
const MAC_OPEN_TIMEOUT_MS = 10_000
const LINUX_QUERY_TIMEOUT_MS = 2_000
const VALID_DESKTOP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.desktop$/

const trackedPreviewDirs: string[] = []
let quitCleanupRegistered = false

type BrowserLaunchOutcome = 'opened' | 'unconfirmed' | 'failed'

type OpenHtmlPreviewDeps = {
  getTempRoot?: () => string
  openFileInBrowser?: (filePath: string) => Promise<BrowserLaunchOutcome>
  now?: () => number
}

function getPreviewTempRoot(): string {
  try {
    return join(app.getPath('userData'), HTML_PREVIEW_DIR_NAME)
  } catch {
    const uid = process.getuid?.()
    const suffix = uid === undefined ? '' : `-${uid}`
    return join(tmpdir(), `${FALLBACK_TEMP_DIR_PREFIX}${suffix}`)
  }
}

async function ensurePrivatePreviewRoot(rootDir: string): Promise<void> {
  try {
    await mkdir(rootDir, { recursive: true, mode: 0o700 })
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'EEXIST') {
      throw error
    }
  }
  const entry = await lstat(rootDir)
  if (!entry.isDirectory()) {
    throw new Error(`${rootDir} is not a directory`)
  }
  const uid = process.getuid?.()
  if (uid !== undefined && (entry.uid !== uid || (entry.mode & 0o022) !== 0)) {
    throw new Error(`${rootDir} is not a private directory owned by this user`)
  }
}

async function writeExclusiveNoFollowFile(filePath: string, content: string): Promise<void> {
  const flags =
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(filePath, flags, 0o600)
  try {
    await handle.writeFile(content, { encoding: 'utf8' })
  } finally {
    await handle.close()
  }
}

function cleanupTrackedPreviewDirs(): void {
  const dirs = trackedPreviewDirs.splice(0)
  for (const dir of dirs) {
    void rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

function registerQuitCleanup(): void {
  if (quitCleanupRegistered) {
    return
  }
  quitCleanupRegistered = true
  if (typeof app?.once === 'function') {
    app.once('will-quit', cleanupTrackedPreviewDirs)
  }
}

function trackPreviewDir(dir: string): void {
  registerQuitCleanup()
  trackedPreviewDirs.push(dir)
  while (trackedPreviewDirs.length > MAX_KEPT_PREVIEW_DIRS) {
    const oldest = trackedPreviewDirs.shift()
    if (oldest) {
      void rm(oldest, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

async function pruneStalePreviewDirs(rootDir: string, now: number): Promise<void> {
  try {
    const entries = await readdir(rootDir, { withFileTypes: true })
    await Promise.all(
      entries.map(async (entry) => {
        if (!entry.isDirectory() || !entry.name.startsWith(PREVIEW_DIR_PREFIX)) {
          return
        }
        const entryPath = join(rootDir, entry.name)
        if (trackedPreviewDirs.includes(entryPath)) {
          return
        }
        try {
          const info = await stat(entryPath)
          if (now - info.mtimeMs >= STALE_PREVIEW_MAX_AGE_MS) {
            await rm(entryPath, { recursive: true, force: true })
          }
        } catch {
          /* best effort */
        }
      })
    )
  } catch {
    /* best effort */
  }
}

function isCurrentMacAppBundle(appPath: string): boolean {
  const normalized = posix.normalize(appPath).replace(/\/+$/, '').toLowerCase()
  return posix.normalize(process.execPath).toLowerCase().startsWith(`${normalized}/`)
}

async function openInMacDefaultBrowser(filePath: string): Promise<BrowserLaunchOutcome> {
  try {
    const { path: browserPath } = await app.getApplicationInfoForProtocol('https://')
    if (
      browserPath.startsWith('/') &&
      browserPath.toLowerCase().endsWith('.app') &&
      !isCurrentMacAppBundle(browserPath)
    ) {
      const result = await runProcess({
        program: '/usr/bin/open',
        args: ['-a', browserPath, filePath],
        env: {},
        timeoutMs: MAC_OPEN_TIMEOUT_MS
      })
      if (result.code === 0) {
        return 'opened'
      }
    }
  } catch {
    /* fall through to system default opener */
  }
  return (await openPathWithSystemDefault(filePath)) === '' ? 'opened' : 'failed'
}

function spawnDetachedLinuxLauncher(
  program: string,
  args: string[],
  cwd: string
): Promise<BrowserLaunchOutcome> {
  const settled = new Promise<BrowserLaunchOutcome>((resolve) => {
    const child = spawnProcess({
      program,
      args,
      cwd,
      env: { ...process.env, MM_NOTTTY: '1' },
      detached: true,
      stdio: 'ignore'
    })
    child.once('error', () => resolve('failed'))
    child.once('exit', (code) => resolve(code === 0 ? 'opened' : 'failed'))
    // Cold browser launches may stay alive past the settle window; do not kill the launcher.
    child.unref()
  })
  return withTimeout<BrowserLaunchOutcome>(settled, LINUX_OPEN_PATH_SETTLE_BOUND_MS, 'unconfirmed')
}

async function queryLinuxDefaultBrowserDesktopId(): Promise<string | null> {
  const queries: [string, string[]][] = [
    ['xdg-settings', ['get', 'default-web-browser']],
    ['xdg-mime', ['query', 'default', 'x-scheme-handler/https']]
  ]
  for (const [program, args] of queries) {
    try {
      const result = await runProcess({
        program,
        args,
        timeoutMs: LINUX_QUERY_TIMEOUT_MS
      })
      const candidate = result.code === 0 ? result.stdout.trim().split('\n')[0]?.trim() : ''
      if (candidate && VALID_DESKTOP_ID_RE.test(candidate)) {
        return candidate
      }
    } catch {
      /* try next query */
    }
  }
  return null
}

async function findLinuxDesktopFile(desktopId: string): Promise<string | null> {
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share')
    .split(':')
    .filter(Boolean)
  const searchDirs = [dataHome, ...dataDirs]
  for (const base of searchDirs) {
    const candidate = join(base, 'applications', desktopId)
    try {
      await access(candidate)
      return candidate
    } catch {
      /* keep searching */
    }
  }
  return null
}

async function openInLinuxDefaultBrowser(filePath: string): Promise<BrowserLaunchOutcome> {
  const fileUrl = pathToFileURL(filePath).href
  const cwd = dirname(filePath)
  const desktopId = await queryLinuxDefaultBrowserDesktopId()
  if (desktopId) {
    const gtkOutcome = await spawnDetachedLinuxLauncher('gtk-launch', [desktopId, fileUrl], cwd)
    if (gtkOutcome !== 'failed') {
      return gtkOutcome
    }
    const desktopFile = await findLinuxDesktopFile(desktopId)
    if (desktopFile) {
      const gioOutcome = await spawnDetachedLinuxLauncher(
        'gio',
        ['launch', desktopFile, fileUrl],
        cwd
      )
      if (gioOutcome !== 'failed') {
        return gioOutcome
      }
    }
  }
  return spawnDetachedLinuxLauncher('xdg-open', [fileUrl], cwd)
}

async function defaultOpenHtmlFileInSystemBrowser(filePath: string): Promise<BrowserLaunchOutcome> {
  if (process.platform === 'darwin') {
    return openInMacDefaultBrowser(filePath)
  }
  if (process.platform === 'win32') {
    try {
      if (await openHtmlFragmentInSystemBrowser(pathToFileURL(filePath))) {
        return 'opened'
      }
    } catch {
      /* fall through to system default opener */
    }
    return (await openPathWithSystemDefault(filePath)) === '' ? 'opened' : 'failed'
  }
  if (process.platform === 'linux') {
    return openInLinuxDefaultBrowser(filePath)
  }
  return (await openPathWithSystemDefault(filePath)) === '' ? 'opened' : 'failed'
}

/** Writes an inert HTML preview into a private per-preview directory and opens it in the system browser. */
export async function openHtmlPreviewInSystemBrowser(
  rawHtml: unknown,
  deps: OpenHtmlPreviewDeps = {}
): Promise<boolean> {
  if (typeof rawHtml !== 'string' || rawHtml.trim().length === 0) {
    return false
  }
  if (Buffer.byteLength(rawHtml, 'utf8') > MAX_HTML_PREVIEW_BYTES) {
    return false
  }

  const rootDir = (deps.getTempRoot ?? getPreviewTempRoot)()
  const openFileInBrowser = deps.openFileInBrowser ?? defaultOpenHtmlFileInSystemBrowser
  const now = (deps.now ?? Date.now)()

  let previewDir: string | null = null
  try {
    await ensurePrivatePreviewRoot(rootDir)
    previewDir = await mkdtemp(join(rootDir, PREVIEW_DIR_PREFIX))
    const previewEntry = await lstat(previewDir)
    if (!previewEntry.isDirectory()) {
      throw new Error(`${previewDir} is not a directory`)
    }
    const filePath = join(previewDir, PREVIEW_FILE_NAME)
    await writeExclusiveNoFollowFile(filePath, ensureInertHtmlDocument(rawHtml))
    const outcome = await openFileInBrowser(filePath)
    if (outcome === 'failed') {
      await rm(previewDir, { recursive: true, force: true }).catch(() => undefined)
      return false
    }
    // Retain the directory for both confirmed and unconfirmed (slow cold browser) launches.
    trackPreviewDir(previewDir)
    void pruneStalePreviewDirs(rootDir, now)
    return true
  } catch {
    if (previewDir) {
      await rm(previewDir, { recursive: true, force: true }).catch(() => undefined)
    }
    return false
  }
}
