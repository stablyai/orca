import { clipboard } from 'electron'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import {
  assertClipboardTextWriteWithinLimitWithYield,
  CLIPBOARD_TEXT_WRITE_MAX_BYTES,
  CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR
} from '../../../shared/clipboard/clipboard-text'
import { CLIPBOARD_IMAGE_MAX_BASE64_CHARS } from '../../../shared/clipboard/clipboard-image'
import { isCurrentLinuxWaylandSession } from '../../startup/linux-display/current-linux-wayland-session'
import { writeClipboardTextAndVerify } from './clipboard-text-write-verify'
import { runWaylandClipboardHelper } from './wayland-clipboard-helper'

const WAYLAND_CLIPBOARD_WRITE_FAILED_ERROR = 'Wayland clipboard write failed'
const WAYLAND_PRIMARY_SELECTION_WRITE_FAILED_ERROR = 'Wayland primary selection write failed'
const MAX_PENDING_CLIPBOARD_WRITES = 32
const MAX_PENDING_CLIPBOARD_OPERATION_BYTES = CLIPBOARD_IMAGE_MAX_BASE64_CHARS * 2

export class ClipboardPublisherBusyError extends Error {
  constructor() {
    super('Too many pending clipboard writes')
  }
}

export type ClipboardTextWriteKind = 'terminal' | 'ordinary'

type ClipboardTextWriteTarget = 'clipboard' | 'primary'

type ClipboardTextPublisherDeps = {
  isWayland: () => boolean
  run: (spec: Omit<ProcessSpec, 'program' | 'env'>) => Promise<ProcessResult>
  clearCache: () => void
  write: (text: string, kind: ClipboardTextWriteKind) => void | Promise<void>
  writePrimary: (text: string) => void | Promise<void>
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
  function publish<T>(retainedBytes: number, operation: () => T | Promise<T>): Promise<T> {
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
        return await operation()
      } finally {
        operationCount -= 1
        operationBytes -= retainedBytes
      }
    })
  }
  function publishTextTo(
    text: unknown,
    kind: ClipboardTextWriteKind,
    target: ClipboardTextWriteTarget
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
        if (!wayland) {
          await (target === 'primary' ? deps.writePrimary(safeText) : deps.write(safeText, kind))
          return
        }
        const result = await deps.run({
          ...(target === 'primary' ? { args: ['--write-primary'] } : {}),
          input: safeText,
          timeoutMs: 2000,
          stdio: ['pipe', 'ignore', 'ignore']
        })
        if (result.code !== 0 || result.timedOut) {
          throw new Error(
            target === 'primary'
              ? WAYLAND_PRIMARY_SELECTION_WRITE_FAILED_ERROR
              : WAYLAND_CLIPBOARD_WRITE_FAILED_ERROR
          )
        }
        // Discard any rejected Chromium source after the helper has established the actual owner.
        if (target === 'clipboard') {
          deps.clearCache()
        }
      } finally {
        count -= 1
        queuedCodeUnits -= text.length
      }
    })
  }
  function publishText(text: unknown, kind: ClipboardTextWriteKind = 'terminal'): Promise<void> {
    return publishTextTo(text, kind, 'clipboard')
  }
  function publishPrimaryText(text: unknown): Promise<void> {
    return publishTextTo(text, 'terminal', 'primary')
  }
  return { publish, publishText, publishPrimaryText }
}

export const {
  publish: publishClipboardOperation,
  publishText: publishClipboardText,
  publishPrimaryText: publishPrimarySelectionText
} = createClipboardPublisher({
  isWayland: isCurrentLinuxWaylandSession,
  run: runWaylandClipboardHelper,
  clearCache: () => clipboard.clear(),
  write: (text, kind) =>
    kind === 'terminal' ? writeClipboardTextAndVerify(text) : clipboard.writeText(text),
  writePrimary: (text) => clipboard.selection.writeText(text),
  validate: assertClipboardTextWriteWithinLimitWithYield
})
