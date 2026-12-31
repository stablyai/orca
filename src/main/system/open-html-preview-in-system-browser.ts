import { app } from 'electron'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcess } from '@orca/process-host'
import { ensureInertHtmlDocument } from '#shared/markdown/inert-html-frame-head'
import { openPathWithSystemDefault } from '../system-default-open-path'
import { openHtmlFragmentInSystemBrowser } from './open-html-fragment-in-system-browser'

const HTML_PREVIEW_TEMP_DIR_NAME = 'orca-html-previews'
const PREVIEW_DIR_PREFIX = 'preview-'
const PREVIEW_FILE_NAME = 'preview.html'
export const MAX_HTML_PREVIEW_BYTES = 2 * 1024 * 1024
const MAX_KEPT_PREVIEW_DIRS = 16
const STALE_PREVIEW_MAX_AGE_MS = 60 * 60 * 1000
const MAC_OPEN_TIMEOUT_MS = 10_000

const trackedPreviewDirs: string[] = []
let quitCleanupRegistered = false

type OpenHtmlPreviewDeps = {
  getTempRoot?: () => string
  openFileInBrowser?: (filePath: string) => Promise<boolean>
  now?: () => number
}

function getPreviewTempRoot(): string {
  let base: string
  try {
    base = app.getPath('temp')
  } catch {
    base = tmpdir()
  }
  return join(base, HTML_PREVIEW_TEMP_DIR_NAME)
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

async function openInMacDefaultBrowser(filePath: string): Promise<boolean> {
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
        return true
      }
    }
  } catch {
    /* fall through to system default opener */
  }
  return (await openPathWithSystemDefault(filePath)) === ''
}

async function defaultOpenHtmlFileInSystemBrowser(filePath: string): Promise<boolean> {
  if (process.platform === 'darwin') {
    return openInMacDefaultBrowser(filePath)
  }
  if (process.platform === 'win32') {
    try {
      if (await openHtmlFragmentInSystemBrowser(pathToFileURL(filePath))) {
        return true
      }
    } catch {
      /* fall through to system default opener */
    }
  }
  return (await openPathWithSystemDefault(filePath)) === ''
}

/** Writes an inert HTML preview into a private per-preview temp directory and opens it in the system browser. */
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
    await mkdir(rootDir, { recursive: true, mode: 0o700 })
    previewDir = await mkdtemp(join(rootDir, PREVIEW_DIR_PREFIX))
    const filePath = join(previewDir, PREVIEW_FILE_NAME)
    await writeFile(filePath, ensureInertHtmlDocument(rawHtml), { encoding: 'utf8', mode: 0o600 })
    const opened = await openFileInBrowser(filePath)
    if (!opened) {
      await rm(previewDir, { recursive: true, force: true }).catch(() => undefined)
      return false
    }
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
