import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, win32 } from 'node:path'
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { hasErrorCode } from '#shared/errors/errno-code'
import { isDrivePath } from '#shared/file-access/host-browse-paths'
import { extractUncShareHost } from '#shared/file-access/unc-host'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../../main/native-chat/conversation-files/native-chat-scratch-env'
import {
  CHAT_CAPTURE_MARKER,
  nativeChatScratchFolderFor
} from '../../main/native-chat/conversation-files/native-chat-scratch-folder'
import { getWslCallerDistro, toWslCallerPath } from '../hosts/wsl-caller-distro'

const SCREENSHOT_TTL_MS = 24 * 60 * 60 * 1000
const SCREENSHOT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000
const SCREENSHOT_CLEANUP_MARKER = '.last-cleanup'
const SCREENSHOT_FILE_SUFFIX = /-(screenshot\.(png|jpg|img)|page\.pdf)$/
const CHAT_SCREENSHOT_NAME = /^orca-cli-[a-zA-Z0-9._-]*-screenshot\.(png|jpg|img)$/

export type CliScreenshotTempDir = { envVar: string; dirName: string; preferChatScratch?: boolean }

/** Saves a base64 capture (screenshot or PDF) where the CLI runs, so the agent can open the file. */
export function writeCliScreenshotTempFile(
  dir: CliScreenshotTempDir,
  requestId: string,
  data: string,
  extension: 'png' | 'jpg' | 'img' | 'pdf'
): { path: string; expiresAt: string } {
  const name = extension === 'pdf' ? 'page' : 'screenshot'
  const filename = `${safeCliFileStem(requestId)}-${name}.${extension}`
  const bytes = Buffer.from(data, 'base64')
  const override = process.env[dir.envVar]
  const capture =
    !override && dir.preferChatScratch
      ? tryWriteChatScreenshot(dir.dirName, filename, bytes)
      : undefined
  const path = capture ?? writeCapture(override || join(tmpdir(), dir.dirName), filename, bytes)
  return {
    // A WSL shell opens the Windows temp file through its drive mount, not as C:\...
    path: toWslCallerPath(path),
    expiresAt: new Date(Date.now() + SCREENSHOT_TTL_MS).toISOString()
  }
}

export function isAbsoluteScreenshotProfile(profile: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') {
    return posix.isAbsolute(profile)
  }
  if (isDrivePath(profile)) {
    return win32.isAbsolute(profile)
  }
  // win32.parse stops at the UNC prefix on extended paths, before the server and share.
  const unc = profile.replaceAll('/', '\\').replace(/^\\\\\?\\UNC\\/i, '\\\\')
  const root = win32.parse(unc).root
  const share = win32.basename(root)
  return extractUncShareHost(root) !== null && !/^(?:\.{0,2}|pipe)$/i.test(share)
}

// Only the launching chat owns this folder. A forwarded CLI may run on another machine.
function tryWriteChatScreenshot(
  dirName: string,
  filename: string,
  bytes: Buffer
): string | undefined {
  const sessionId = readInjectedAgentSessionId()
  const profile = process.env.ORCA_USER_DATA_PATH
  const folder = process.env[NATIVE_CHAT_SCRATCH_DIR_ENV]
  if (!sessionId || !profile || !folder || process.env.ORCA_CLI_CWD || getWslCallerDistro()) {
    return undefined
  }
  if (
    !isAbsoluteScreenshotProfile(profile, process.platform) ||
    nativeChatScratchFolderFor(profile, sessionId) !== folder
  ) {
    return undefined
  }
  try {
    if (!lstatSync(dirname(folder)).isDirectory() || !lstatSync(folder).isDirectory()) {
      return undefined
    }
    return writeCapture(join(folder, `.${dirName}`), `orca-cli-${filename}`, bytes, true)
  } catch {
    // A closed chat or read-only profile must not prevent a capture.
    return undefined
  }
}

function writeCapture(
  outputDir: string,
  filename: string,
  bytes: Buffer,
  chatScratch = false
): string {
  // Only Native Chat may create the parent, which can disappear after validation.
  let created = false
  try {
    mkdirSync(outputDir, { recursive: !chatScratch, mode: 0o700 })
    created = true
  } catch (error) {
    if (!chatScratch || !hasErrorCode(error, 'EEXIST')) {
      throw error
    }
  }
  const stat = lstatSync(outputDir)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Unsafe screenshot temp path: ${outputDir}`)
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`Screenshot temp path is not owned by the current user: ${outputDir}`)
  }
  if (chatScratch) {
    const marker = join(outputDir, CHAT_CAPTURE_MARKER)
    if (created) {
      writeFileSync(marker, '', { mode: 0o600, flag: 'wx' })
    } else {
      // Never claim or sweep an existing directory on the strength of its name.
      const owner = lstatSync(marker)
      if (!owner.isFile() || owner.nlink !== 1 || owner.size !== 0) {
        throw new Error('Unrecognized screenshot directory')
      }
    }
  }
  chmodSync(outputDir, 0o700)
  cleanupExpiredScreenshots(outputDir, chatScratch ? CHAT_SCREENSHOT_NAME : SCREENSHOT_FILE_SUFFIX)
  const path = join(outputDir, filename)
  writeFileSync(path, bytes, { mode: 0o600, flag: chatScratch ? 'wx' : 'w' })
  return path
}

function cleanupExpiredScreenshots(outputDir: string, managedFile: RegExp): void {
  const now = Date.now()
  const markerPath = join(outputDir, SCREENSHOT_CLEANUP_MARKER)
  try {
    const marker = lstatSync(markerPath, { throwIfNoEntry: false })
    if (marker?.isFile() && marker.nlink === 1) {
      if (marker.mtimeMs > now - SCREENSHOT_CLEANUP_INTERVAL_MS) {
        return
      }
      // Recreate stale markers exclusively so a linked marker is never written through.
      unlinkSync(markerPath)
    }
  } catch {
    // Missing or unreadable marker means this process should attempt cleanup.
  }

  const cutoff = now - SCREENSHOT_TTL_MS
  for (const entry of readdirSync(outputDir)) {
    if (!managedFile.test(entry)) {
      continue
    }
    const path = join(outputDir, entry)
    try {
      const file = lstatSync(path)
      if (file.isFile() && file.mtimeMs < cutoff) {
        rmSync(path, { force: true })
      }
    } catch {
      // A raced temp file must not fail screenshot formatting.
    }
  }
  try {
    writeFileSync(markerPath, `${now}\n`, { mode: 0o600, flag: 'wx' })
  } catch {
    // A failed cleanup marker must not hide the screenshot.
  }
}

function safeCliFileStem(value: string): string {
  return value.replaceAll(/[^a-zA-Z0-9._-]/g, '_')
}
