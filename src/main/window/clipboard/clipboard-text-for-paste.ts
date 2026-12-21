import { app } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import {
  CLIPBOARD_IMAGE_MAX_PIXELS,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR
} from '../../../shared/clipboard/clipboard-image'
import { CLIPBOARD_READ_INTERRUPTED_ERROR } from '../../../shared/clipboard/clipboard-text'

type MacClipboard = {
  changeCount: () => number
  read: {
    (changeCount: number, format: string, done: (text: string | null) => void): void
    (
      changeCount: number,
      format: string,
      done: (value: Buffer | number | 'pixel-limit' | null) => void,
      limit: number,
      maxPixels: number
    ): void
  }
}

let addon: MacClipboard | null | undefined
const pending = new Map<string, { changeCount: number; value: Promise<string> }>()

function isMacClipboard(value: unknown): value is MacClipboard {
  return (
    typeof value === 'object' &&
    value !== null &&
    'changeCount' in value &&
    typeof value.changeCount === 'function' &&
    'read' in value &&
    typeof value.read === 'function'
  )
}

function macClipboard(): MacClipboard | null {
  if (addon === undefined) {
    try {
      const root = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'out/native')
      const reader: unknown = createRequire(import.meta.url)(join(root, 'orca_clipboard_text.node'))
      if (!isMacClipboard(reader)) {
        throw new Error('Incompatible macOS pasteboard reader')
      }
      addon = reader
    } catch (error) {
      console.warn('[clipboard] Could not load the macOS pasteboard reader:', error)
      addon = null
    }
  }
  return addon
}

export function isCurrentClipboard(changeCount: number): boolean {
  return (
    changeCount >= 0 &&
    process.platform === 'darwin' &&
    macClipboard()?.changeCount() === changeCount
  )
}

export function macClipboardSnapshot(expected?: number) {
  const mac = process.platform === 'darwin' ? macClipboard() : null
  if (!mac) {
    if (expected !== undefined) {
      throw new Error(CLIPBOARD_READ_INTERRUPTED_ERROR)
    }
    return undefined
  }
  const changeCount = mac.changeCount()
  if (changeCount < 0 || (expected !== undefined && changeCount !== expected)) {
    throw new Error(CLIPBOARD_READ_INTERRUPTED_ERROR)
  }
  function assertCurrent(): void {
    if (!isCurrentClipboard(changeCount)) {
      throw new Error(CLIPBOARD_READ_INTERRUPTED_ERROR)
    }
  }
  const read = (format: string): Promise<string> => {
    // Share a promised item across repeated Cmd+V, but never wait behind a previous copy.
    const current = pending.get(format)
    if (current?.changeCount === changeCount) {
      return current.value
    }
    const value = new Promise<string>((resolve, reject) => {
      mac.read(changeCount, format, (data) => {
        if (mac.changeCount() !== changeCount) {
          reject(new Error(CLIPBOARD_READ_INTERRUPTED_ERROR))
        } else if (data === null) {
          reject(new Error('Clipboard format unavailable'))
        } else {
          resolve(data)
        }
      })
    }).finally(() => {
      if (pending.get(format)?.value === value) {
        pending.delete(format)
      }
    })
    pending.set(format, { changeCount, value })
    return value
  }
  const readBuffer = (format: string, limit: number): Promise<Buffer | number> =>
    new Promise((resolve, reject) => {
      mac.read(
        changeCount,
        format,
        (value) => {
          if (mac.changeCount() !== changeCount) {
            reject(new Error(CLIPBOARD_READ_INTERRUPTED_ERROR))
          } else if (value === 'pixel-limit') {
            reject(new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR))
          } else if (value === null) {
            resolve(Buffer.alloc(0))
          } else {
            resolve(value)
          }
        },
        limit,
        CLIPBOARD_IMAGE_MAX_PIXELS
      )
    })
  return { changeCount, assertCurrent, read, readBuffer }
}
