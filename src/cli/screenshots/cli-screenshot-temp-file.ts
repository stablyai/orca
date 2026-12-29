import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../../main/native-chat/conversation-files/native-chat-scratch-env'
import { toWslCallerPath } from '../hosts/wsl-caller-distro'

const SCREENSHOT_TTL_MS = 24 * 60 * 60 * 1000
const SCREENSHOT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000
const SCREENSHOT_CLEANUP_MARKER = '.last-cleanup'
const SCREENSHOT_FILE_SUFFIX = /-(screenshot\.(png|jpg|img)|page\.pdf)$/

export type CliScreenshotTempDir = { envVar: string; dirName: string }

export function writeCliScreenshot(
  dir: CliScreenshotTempDir,
  requestId: string,
  data: string,
  extension: 'png' | 'jpg' | 'img'
): { path: string; expiresAt?: string } {
  const scratch = process.env[NATIVE_CHAT_SCRATCH_DIR_ENV]
  if (!process.env[dir.envVar] && scratch && isAbsolute(scratch)) {
    try {
      // Chat cleanup owns these captures. Don't run the shared temp folder's 24-hour sweep here.
      const root = resolve(scratch)
      checkDirectory(root, true)
      const folder = join(root, dir.dirName)
      if (!lstatSync(folder, { throwIfNoEntry: false })) {
        mkdirSync(folder, { mode: 0o700 })
      }
      checkDirectory(folder, true)
      const path = join(folder, `${safeCliFileStem(requestId)}-screenshot.${extension}`)
      writeFileSync(path, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 })
      return { path: toWslCallerPath(path) }
    } catch {
      // Missing, unsafe or unwritable scratch storage must not lose the capture.
    }
  }
  return writeCliScreenshotTempFile(dir, requestId, data, extension)
}

/** Saves a base64 capture (screenshot or PDF) where the CLI runs, so the agent can open the file. */
export function writeCliScreenshotTempFile(
  dir: CliScreenshotTempDir,
  requestId: string,
  data: string,
  extension: 'png' | 'jpg' | 'img' | 'pdf'
): { path: string; expiresAt: string } {
  const outputDir = screenshotTempDir(dir)
  cleanupExpiredScreenshots(outputDir)
  const name = extension === 'pdf' ? 'page' : 'screenshot'
  const path = join(outputDir, `${safeCliFileStem(requestId)}-${name}.${extension}`)
  writeFileSync(path, Buffer.from(data, 'base64'), { mode: 0o600 })
  return {
    // A WSL shell opens the Windows temp file through its drive mount, not as C:\...
    path: toWslCallerPath(path),
    expiresAt: new Date(Date.now() + SCREENSHOT_TTL_MS).toISOString()
  }
}

function screenshotTempDir(dir: CliScreenshotTempDir): string {
  const outputDir = process.env[dir.envVar] || join(tmpdir(), dir.dirName)
  mkdirSync(outputDir, { recursive: true, mode: 0o700 })
  checkDirectory(outputDir)
  chmodSync(outputDir, 0o700)
  return outputDir
}

function checkDirectory(outputDir: string, rejectSharedWrites = false): void {
  const stat = lstatSync(outputDir)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Unsafe screenshot temp path: ${outputDir}`)
  }
  if (rejectSharedWrites && process.platform !== 'win32' && (stat.mode & 0o022) !== 0) {
    throw new Error(`Screenshot directory is writable by other users: ${outputDir}`)
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`Screenshot temp path is not owned by the current user: ${outputDir}`)
  }
}

function cleanupExpiredScreenshots(outputDir: string): void {
  const now = Date.now()
  const markerPath = join(outputDir, SCREENSHOT_CLEANUP_MARKER)
  try {
    // Throttle synchronous cleanup scans across repeated screenshots.
    if (statSync(markerPath).mtimeMs > now - SCREENSHOT_CLEANUP_INTERVAL_MS) {
      return
    }
  } catch {
    // Missing or unreadable marker means this process should attempt cleanup.
  }

  const cutoff = now - SCREENSHOT_TTL_MS
  for (const entry of readdirSync(outputDir)) {
    if (!SCREENSHOT_FILE_SUFFIX.test(entry)) {
      continue
    }
    const path = join(outputDir, entry)
    try {
      if (statSync(path).mtimeMs < cutoff) {
        rmSync(path, { force: true })
      }
    } catch {
      // A raced temp file must not fail screenshot formatting.
    }
  }
  try {
    writeFileSync(markerPath, `${now}\n`, { mode: 0o600 })
  } catch {
    // A failed cleanup marker must not hide the screenshot.
  }
}

function safeCliFileStem(value: string): string {
  return value.replaceAll(/[^a-zA-Z0-9._-]/g, '_')
}
