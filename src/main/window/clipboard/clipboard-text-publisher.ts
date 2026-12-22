import { clipboardCopyOrder, createClipboardCopyOrder } from './clipboard-copy-order'
import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { app, clipboard } from 'electron'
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

const WAYLAND_CLIPBOARD_WRITE_FAILED_ERROR = 'Wayland clipboard write failed'
const MAX_PENDING_CLIPBOARD_WRITES = 32
const MAX_PENDING_CLIPBOARD_OPERATION_BYTES = CLIPBOARD_IMAGE_MAX_BASE64_CHARS * 2

export class ClipboardPublisherBusyError extends Error {
  constructor() {
    super('Too many pending clipboard writes')
  }
}

export type ClipboardTextWriteKind = 'terminal' | 'ordinary'

type ConfirmationOwner = { senderId: number; signal: AbortSignal; ticket?: number }

type ClipboardTextPublisherDeps = {
  isWayland: () => boolean
  helperPath: () => string | Promise<string>
  run: typeof runProcess
  clearCache: () => void
  write: (text: string, kind: ClipboardTextWriteKind) => void | Promise<void>
  validate: (text: string) => Promise<string>
}

// Workaround for https://github.com/electron/electron/issues/54645; removal checks are in the native README.
export function createClipboardPublisher(
  deps: ClipboardTextPublisherDeps,
  order = createClipboardCopyOrder()
) {
  let pending = Promise.resolve()
  const { reserve, published, superseded } = order
  const senders = new Map<number, { count: number; bytes: number }>()
  let confirmingBytes = 0
  let confirmingCount = 0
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
  function publish<T extends void | { ok: boolean }>(
    retainedBytes: number,
    operation: (markPublished: () => void) => T | Promise<T>
  ): Promise<T> {
    if (
      operationCount >= MAX_PENDING_CLIPBOARD_WRITES ||
      retainedBytes > MAX_PENDING_CLIPBOARD_OPERATION_BYTES - operationBytes
    ) {
      return Promise.reject(new ClipboardPublisherBusyError())
    }
    const request = reserve()
    operationCount += 1
    operationBytes += retainedBytes
    return enqueue(async () => {
      try {
        const result = await operation(() => {
          published(request)
        })
        // File copies can report failure without rejecting.
        if (result === undefined || result.ok) {
          published(request)
        }
        return result
      } finally {
        operationCount -= 1
        operationBytes -= retainedBytes
      }
    })
  }
  async function write(
    request: number | undefined,
    safeText: string,
    kind: ClipboardTextWriteKind,
    program?: string
  ): Promise<void> {
    if (program === undefined) {
      await deps.write(safeText, kind)
      return
    }
    // Data control and the X11 fallback can lose the acknowledgement after
    // selection changed. Fence older replies even though the caller sees failure.
    const result = await deps.run({
      program,
      input: safeText,
      timeoutMs: 2000,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    // Input, library, display and setup errors happen before either backend
    // can claim the selection. Other failures may follow a compositor handoff.
    if (
      request !== undefined &&
      (result.timedOut || ![65, 69, 78, 79].includes(result.code ?? -1))
    ) {
      published(request)
    }
    if (result.code !== 0 || result.timedOut) {
      throw new Error(WAYLAND_CLIPBOARD_WRITE_FAILED_ERROR)
    }
    // Discard any rejected Chromium source after the helper has established the actual owner.
    deps.clearCache()
  }

  // Wait for earlier publications without occupying the FIFO or its admission slots.
  // A different window can decline or fail its own copy. Admission alone
  // never supersedes a pending link. The originating renderer checks its own request.
  async function publishConfirmed(
    text: string,
    kind: ClipboardTextWriteKind,
    confirm: () => Promise<boolean>,
    owner?: ConfirmationOwner
  ): Promise<void> {
    const senderId = owner?.senderId ?? 0
    const signal = owner?.signal
    const sender = senders.get(senderId) ?? { count: 0, bytes: 0 }
    if (
      sender.count >= MAX_PENDING_CLIPBOARD_WRITES / 2 ||
      text.length > CLIPBOARD_TEXT_WRITE_MAX_BYTES / 2 - sender.bytes ||
      confirmingCount >= MAX_PENDING_CLIPBOARD_WRITES ||
      text.length > CLIPBOARD_TEXT_WRITE_MAX_BYTES - confirmingBytes
    ) {
      throw new ClipboardPublisherBusyError()
    }
    const request = owner?.ticket ?? reserve()
    senders.set(senderId, sender)
    sender.count += 1
    sender.bytes += text.length
    confirmingCount += 1
    confirmingBytes += text.length
    try {
      let preceding = pending
      await waitForPromiseWithSignal(pending, signal)
      if (superseded(request)) {
        return
      }
      const safeText = await waitForPromiseWithSignal(deps.validate(text), signal)
      const program = deps.isWayland()
        ? await waitForPromiseWithSignal(Promise.resolve(deps.helperPath()), signal)
        : undefined
      // A write admitted during confirmation may itself fail. Recheck ownership
      // after it settles instead of leaving an approved link waiting in the FIFO.
      while (!superseded(request)) {
        if (preceding !== pending) {
          preceding = pending
          await waitForPromiseWithSignal(preceding, signal)
          continue
        }
        if (!(await waitForPromiseWithSignal(confirm(), signal))) {
          return
        }
        if (preceding !== pending) {
          continue
        }
        // Renderer confirmation and native publication cannot be atomic across IPC.
        // Once dispatched, even a Wayland helper write can no longer be revoked.
        await enqueue(async () => {
          if (signal?.aborted || superseded(request)) {
            return
          }
          await write(request, safeText, kind, program)
          published(request)
        })
        return
      }
    } catch (error) {
      if (!isAbortSignalReason(signal, error)) {
        throw error
      }
    } finally {
      sender.count -= 1
      sender.bytes -= text.length
      if (sender.count === 0) {
        senders.delete(senderId)
      }
      confirmingCount -= 1
      confirmingBytes -= text.length
    }
  }

  function publishText(
    text: unknown,
    kind: ClipboardTextWriteKind = 'terminal',
    confirmWrite?: () => Promise<boolean>,
    owner?: ConfirmationOwner
  ): Promise<void> {
    if (typeof text !== 'string') {
      return Promise.reject(new Error('Clipboard text must be a string'))
    }
    if (text.length > CLIPBOARD_TEXT_WRITE_MAX_BYTES) {
      return Promise.reject(new Error(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))
    }
    if (confirmWrite) {
      return publishConfirmed(text, kind, confirmWrite, owner)
    }
    return queueText(text, kind)
  }

  function queueText(
    text: string,
    kind: ClipboardTextWriteKind,
    cleanup?: { matches: () => Promise<boolean | null>; retry?: () => void }
  ) {
    // Native writes are async too, so every queued write counts against the cap.
    if (
      count >= MAX_PENDING_CLIPBOARD_WRITES ||
      text.length > CLIPBOARD_TEXT_WRITE_MAX_BYTES - queuedCodeUnits
    ) {
      return Promise.reject(new Error('Too many pending clipboard writes'))
    }
    const request = cleanup ? undefined : reserve()
    count += 1
    queuedCodeUnits += text.length
    const wayland = deps.isWayland()
    return enqueue(async () => {
      try {
        const safeText = await deps.validate(text)
        const program = wayland ? await deps.helperPath() : undefined
        if (cleanup) {
          // Native menu Copy can replace the selection during the async read, outside this FIFO.
          const beforeRead = order.snapshot()
          const match = await cleanup.matches()
          if (match === null || superseded(beforeRead)) {
            cleanup.retry?.()
            return
          }
          if (!match) {
            return
          }
          // A Wayland helper can claim the selection after dispatch. Hold native Copy until
          // it settles. External clipboard owners cannot participate in this ordering.
          return await order.runCleanup(() => write(undefined, safeText, kind, program))
        }
        await write(request, safeText, kind, program)
        if (request !== undefined) {
          published(request)
        }
      } finally {
        count -= 1
        queuedCodeUnits -= text.length
      }
    })
  }
  function clearIfMatches(matches: () => Promise<boolean | null>, retry?: () => void) {
    return queueText('', 'ordinary', { matches, retry })
  }
  return { publish, publishText, reserve, clearIfMatches }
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

export const {
  publish: publishClipboardOperation,
  publishText: publishClipboardText,
  reserve: reserveClipboardCopy,
  clearIfMatches: clearClipboardIfMatches
} = createClipboardPublisher(
  {
    isWayland: isCurrentLinuxWaylandSession,
    helperPath: publisherPath,
    run: (spec) => runProcess({ ...spec, env: envWithoutAppImageRuntime(process.env) }),
    clearCache: () => clipboard.clear(),
    write: (text, kind) =>
      kind === 'terminal' ? writeClipboardTextAndVerify(text) : clipboard.writeText(text),
    validate: assertClipboardTextWriteWithinLimitWithYield
  },
  clipboardCopyOrder
)
