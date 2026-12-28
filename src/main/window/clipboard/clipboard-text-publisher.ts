import { app, clipboard } from 'electron'
import { release } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  assertClipboardTextWriteWithinLimitWithYield,
  CLIPBOARD_TEXT_WRITE_MAX_BYTES,
  CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR
} from '../../../shared/clipboard/clipboard-text'
import { CLIPBOARD_IMAGE_MAX_BASE64_CHARS } from '../../../shared/clipboard/clipboard-image'
import { isCurrentLinuxWaylandSession } from '../../startup/linux-display/current-linux-wayland-session'
import { writeClipboardTextAndVerify } from './clipboard-text-write-verify'
import { stageClipboardPublisher } from './clipboard-publisher-executable'
import { envWithoutAppImageRuntime } from '../../pty/shell-startup/appimage-terminal-env'
import { isLegacyAppImageRuntimeIdentity } from '../../updater/linux-package/linux-update-package-type'
import { isWslGuestProcessAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'

const WAYLAND_CLIPBOARD_WRITE_FAILED_ERROR = 'Wayland clipboard write failed'
const MAX_PENDING_CLIPBOARD_WRITES = 32
const MAX_PENDING_CLIPBOARD_OPERATION_BYTES = CLIPBOARD_IMAGE_MAX_BASE64_CHARS * 2

export class ClipboardPublisherBusyError extends Error {
  constructor() {
    super('Too many pending clipboard writes')
  }
}

export type ClipboardTextWriteKind = 'terminal' | 'ordinary'

type ClipboardTextPublisherDeps = {
  isWayland: () => boolean
  helperPath: () => string | Promise<string>
  run: typeof runProcess
  clearCache: () => void
  clearCacheFirst: () => boolean | Promise<boolean>
  write: (text: string, kind: ClipboardTextWriteKind) => void | Promise<void>
  validate: (text: string) => Promise<string>
}

// Workaround for https://github.com/electron/electron/issues/54645; removal checks are in the native README.
export function createClipboardPublisher(deps: ClipboardTextPublisherDeps) {
  let pending = Promise.resolve()
  let count = 0
  let queuedCodeUnits = 0
  let operationCount = 0
  let operationBytes = 0
  function enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    const next = pending.then(operation)
    pending = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
  async function writeWaylandClipboard(input: string, args?: string[]): Promise<void> {
    const program = await deps.helperPath()
    const clearFirst = await deps.clearCacheFirst()
    if (clearFirst) {
      deps.clearCache()
    }
    const result = await deps.run({
      program,
      input,
      args,
      timeoutMs: 2000,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    if (result.code !== 0 || result.timedOut) {
      throw new Error(WAYLAND_CLIPBOARD_WRITE_FAILED_ERROR)
    }
    // Discard any rejected Chromium source after the helper has established the actual owner.
    if (!clearFirst) {
      deps.clearCache()
    }
  }
  function publish<T>(
    retainedBytes: number,
    operation: (writeWayland?: typeof writeWaylandClipboard) => T | Promise<T>
  ): Promise<T> {
    if (
      operationCount >= MAX_PENDING_CLIPBOARD_WRITES ||
      retainedBytes > MAX_PENDING_CLIPBOARD_OPERATION_BYTES - operationBytes
    ) {
      return Promise.reject(new ClipboardPublisherBusyError())
    }
    operationCount += 1
    operationBytes += retainedBytes
    return enqueue(async () => {
      try {
        return await operation(deps.isWayland() ? writeWaylandClipboard : undefined)
      } finally {
        operationCount -= 1
        operationBytes -= retainedBytes
      }
    })
  }
  /** `shouldWrite` runs in the queue right before the write, false dropping it; `afterWrite` right after it. */
  function publishText(
    text: unknown,
    kind: ClipboardTextWriteKind = 'terminal',
    shouldWrite?: () => boolean | Promise<boolean>,
    afterWrite?: () => unknown
  ): Promise<void> {
    if (typeof text !== 'string') {
      return Promise.reject(new Error('Clipboard text must be a string'))
    }
    if (text.length > CLIPBOARD_TEXT_WRITE_MAX_BYTES) {
      return Promise.reject(new Error(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))
    }
    // Native writes are async too, so every queued write counts against the cap.
    if (
      count >= MAX_PENDING_CLIPBOARD_WRITES ||
      text.length > CLIPBOARD_TEXT_WRITE_MAX_BYTES - queuedCodeUnits
    ) {
      return Promise.reject(new Error('Too many pending clipboard writes'))
    }
    count += 1
    queuedCodeUnits += text.length
    const wayland = deps.isWayland()
    return enqueue(async () => {
      try {
        const safeText = await deps.validate(text)
        if (shouldWrite && !(await shouldWrite())) {
          return
        }
        if (!wayland) {
          await deps.write(safeText, kind)
          await afterWrite?.()
          return
        }
        await writeWaylandClipboard(safeText)
        await afterWrite?.()
      } finally {
        count -= 1
        queuedCodeUnits -= text.length
      }
    })
  }
  return { publish, publishText }
}

let stagedPublisher: Promise<string> | undefined

function publisherPath(): string | Promise<string> {
  const source = app.isPackaged
    ? join(process.resourcesPath, 'bin', 'orca-wayland-clipboard')
    : join(
        app.getAppPath(),
        'native',
        'wayland-clipboard',
        '.build',
        process.arch,
        'orca-wayland-clipboard'
      )
  if (
    !app.isPackaged ||
    !isLegacyAppImageRuntimeIdentity({
      appImagePath: process.env.APPIMAGE,
      appDirPath: process.env.APPDIR,
      execPath: process.execPath,
      resourcesPath: process.resourcesPath
    })
  ) {
    return source
  }
  // A detached owner must not execute pages from an AppImage mount after Orca exits.
  stagedPublisher ??= stageClipboardPublisher(source, app.getPath('userData')).catch(
    (error: unknown) => {
      stagedPublisher = undefined
      throw error
    }
  )
  return stagedPublisher
}

export const { publish: publishClipboardOperation, publishText: publishClipboardText } =
  createClipboardPublisher({
    isWayland: isCurrentLinuxWaylandSession,
    helperPath: publisherPath,
    run: (spec) => runProcess({ ...spec, env: envWithoutAppImageRuntime(process.env) }),
    clearCache: () => clipboard.clear(),
    // Clearing after the helper can abort WSLg's compositor (#61998); the kernel release covers scrubbed envs.
    clearCacheFirst: () => /microsoft|wsl/i.test(release()) || isWslGuestProcessAsync(),
    write: (text, kind) =>
      kind === 'terminal' ? writeClipboardTextAndVerify(text) : clipboard.writeText(text),
    validate: assertClipboardTextWriteWithinLimitWithYield
  })
