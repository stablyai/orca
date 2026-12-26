import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow, nativeImage, systemPreferences, type IpcMainInvokeEvent } from 'electron'
import { runProcess } from '@orca/process-host'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import { assertTrustedClipboardSender } from '../clipboard/clipboard-ipc-sender-trust'
import {
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR,
  encodeClipboardImageWithinLimit
} from '../../../shared/clipboard/clipboard-image'

export const NATIVE_CHAT_SCREENSHOT_CHANNEL = 'nativeChat:captureInteractiveScreenshot'
export const NATIVE_CHAT_SCREENSHOT_WINDOW_SETTLE_MS = 200
export const NATIVE_CHAT_SCREENSHOT_TIMEOUT_MS = 10 * 60 * 1000

export type NativeChatScreenshotCaptureResult =
  | { status: 'captured'; png: Uint8Array }
  | { status: 'cancelled' }
  | { status: 'permission-denied' }
  | { status: 'failed'; detail: string }
  | { status: 'busy' }
  | { status: 'unsupported' }

export type NativeChatScreenshotCaptureEnvironment = {
  platform: NodeJS.Platform
  screenPermission: () => string
  makeTempDir: () => Promise<string>
  removeTempDir: (path: string) => Promise<void>
  fileSize: (path: string) => Promise<number | null>
  readPng: (path: string) => Promise<Uint8Array | null>
  runCapture: (outputPath: string) => Promise<{ code: number | null; stderr: string }>
  afterWindowsHidden: () => Promise<void>
  withHiddenWindows: <T>(body: () => Promise<T>) => Promise<T>
}

function errorDetail(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  return detail.slice(0, 1_000)
}

function permissionDenied(environment: NativeChatScreenshotCaptureEnvironment): boolean {
  try {
    const status = environment.screenPermission()
    return status === 'denied' || status === 'restricted'
  } catch {
    // The native capture remains the source of truth when the status API is unavailable.
    return false
  }
}

function failedCapture(error: unknown): NativeChatScreenshotCaptureResult {
  return { status: 'failed', detail: errorDetail(error) }
}

/** Hide Orca during native selection, then restore only the windows hidden here. */
export async function withOrcaWindowsHidden<T>(body: () => Promise<T>): Promise<T> {
  const windows = BrowserWindow.getAllWindows().filter(
    (window) => !window.isDestroyed() && window.isVisible()
  )
  const focused = windows.find((window) => window.isFocused())
  const hidden: BrowserWindow[] = []
  const restore = (window: BrowserWindow, activate = false): void => {
    try {
      if (window.isDestroyed()) {
        return
      }
      if (activate) {
        window.show()
      } else {
        window.showInactive()
      }
    } catch (error) {
      console.warn('[native-chat] Could not restore a window after screenshot capture:', error)
    }
  }
  try {
    for (const window of windows) {
      hidden.push(window)
      window.hide()
    }
    return await body()
  } finally {
    for (const window of hidden) {
      restore(window)
    }
    if (focused && hidden.includes(focused)) {
      restore(focused, true)
    }
  }
}

function defaultEnvironment(): NativeChatScreenshotCaptureEnvironment {
  return {
    platform: process.platform,
    screenPermission: () => {
      try {
        return systemPreferences.getMediaAccessStatus('screen')
      } catch {
        return 'unknown'
      }
    },
    makeTempDir: () => mkdtemp(join(tmpdir(), 'orca-chat-screenshot-')),
    removeTempDir: async (path) => {
      await rm(path, { recursive: true, force: true })
    },
    fileSize: async (path) => {
      try {
        return (await stat(path)).size
      } catch {
        return null
      }
    },
    readPng: async (path) => {
      const image = nativeImage.createFromPath(path)
      if (image.isEmpty()) {
        return null
      }
      return encodeClipboardImageWithinLimit(
        image.getSize(),
        (size) => {
          const current = image.getSize()
          const output =
            current.width === size.width && current.height === size.height
              ? image
              : image.resize({ width: size.width, height: size.height, quality: 'best' })
          return output.toPNG()
        },
        (png) => png.byteLength
      )
    },
    runCapture: (outputPath) =>
      runProcess({
        program: '/usr/sbin/screencapture',
        // Native interactive selection handles drag, Escape, window mode and every display.
        args: ['-i', '-x', outputPath],
        timeoutMs: NATIVE_CHAT_SCREENSHOT_TIMEOUT_MS,
        maxOutputBytes: 16 * 1024
      }),
    afterWindowsHidden: () =>
      new Promise((resolve) => {
        setTimeout(resolve, NATIVE_CHAT_SCREENSHOT_WINDOW_SETTLE_MS)
      }),
    withHiddenWindows: withOrcaWindowsHidden
  }
}

/** Capture a native macOS region without persisting temporary files or touching the system clipboard. */
export async function captureNativeChatScreenshot(
  environment: NativeChatScreenshotCaptureEnvironment = defaultEnvironment()
): Promise<NativeChatScreenshotCaptureResult> {
  if (environment.platform !== 'darwin') {
    return { status: 'unsupported' }
  }
  let tempDir: string | undefined
  let result: NativeChatScreenshotCaptureResult
  try {
    tempDir = await environment.makeTempDir()
    const outputPath = join(tempDir, 'screenshot.png')
    result = await environment.withHiddenWindows(async () => {
      // Let the WindowServer finish hiding Orca before the native selection UI reads the screen.
      await environment.afterWindowsHidden()
      const process = await environment.runCapture(outputPath)
      if (process.code !== 0) {
        if (permissionDenied(environment)) {
          return { status: 'permission-denied' }
        }
        return failedCapture(process.stderr.trim() || `screencapture exited with ${process.code}`)
      }
      const size = await environment.fileSize(outputPath)
      if (size === null || size === 0) {
        if (permissionDenied(environment)) {
          return { status: 'permission-denied' }
        }
        // screencapture exits successfully without creating a file when Escape cancels selection.
        return { status: 'cancelled' }
      }
      if (size > CLIPBOARD_IMAGE_MAX_SOURCE_BYTES) {
        return failedCapture(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
      }
      const png = await environment.readPng(outputPath)
      if (!png) {
        return failedCapture('The captured screenshot is not a readable image')
      }
      return { status: 'captured', png }
    })
  } catch (error) {
    result = permissionDenied(environment) ? { status: 'permission-denied' } : failedCapture(error)
  }
  if (tempDir) {
    try {
      await environment.removeTempDir(tempDir)
    } catch (error) {
      return failedCapture(`Could not remove temporary screenshot files: ${errorDetail(error)}`)
    }
  }
  return result
}

let activeCapture: Promise<NativeChatScreenshotCaptureResult> | null = null

/** macOS has one interactive selection UI; concurrent windows receive a visible busy result. */
export function captureNativeChatScreenshotOnce(
  environment?: NativeChatScreenshotCaptureEnvironment
): Promise<NativeChatScreenshotCaptureResult> {
  if (activeCapture) {
    return Promise.resolve({ status: 'busy' })
  }
  const capture = captureNativeChatScreenshot(environment)
  activeCapture = capture
  return capture.finally(() => {
    if (activeCapture === capture) {
      activeCapture = null
    }
  })
}

export function registerNativeChatScreenshotChannel(ipc: IpcHandleRegistrar): void {
  ipc.handle(NATIVE_CHAT_SCREENSHOT_CHANNEL, async (event: IpcMainInvokeEvent) => {
    // As with frame capture, only Orca's fully trusted renderer may read the screen.
    assertTrustedClipboardSender(event)
    return captureNativeChatScreenshotOnce()
  })
}
