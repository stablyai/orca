import { ipcMain, type WebContents } from 'electron'
import { realpath } from 'node:fs/promises'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { FileWatchArgs, FileWatchResult } from '../../../../shared/file-watch/file-watch-types'
import { resolveLocalFileRequestPath } from '../access/local-file-access-resolution'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { usesWindowsPaths } from '../../../filesystem/windows-entry-name'
import { abortWhenRendererGone } from '../../renderer-requests/renderer-lifetime-abort'
import {
  acquireFileWatchEntry,
  closeAllFileWatchEntries,
  closeFileWatchEntry,
  readSnapshot,
  type FileWatchEntry
} from './filesystem-file-watch-entry'

type SenderOwner = {
  senderId: number
  pending: Map<string, symbol>
  watches: Map<string, { entry: FileWatchEntry; listenerKey: string }>
  signal: AbortSignal
  dispose: () => void
}

const senderOwners = new Map<number, SenderOwner>()

// Shares, WSL and device paths report remote writes unreliably or not at all; macOS network
// and external disks mount under /Volumes, where vnode events miss changes made elsewhere.
function isUnwatchablePath(path: string): boolean {
  if (usesWindowsPaths()) {
    return /^[\\/]{2}/.test(path)
  }
  return process.platform === 'darwin' && path.startsWith('/Volumes/')
}

function releaseIdleOwner(owner: SenderOwner): void {
  if (owner.pending.size > 0 || owner.watches.size > 0) {
    return
  }
  if (senderOwners.get(owner.senderId) === owner) {
    senderOwners.delete(owner.senderId)
  }
  owner.dispose()
}

function detachWatch(owner: SenderOwner, id: string): void {
  const watch = owner.watches.get(id)
  owner.watches.delete(id)
  if (watch) {
    const listener = watch.entry.listeners.get(watch.listenerKey)
    listener?.ids.delete(id)
    if (listener?.ids.size === 0) {
      watch.entry.listeners.delete(watch.listenerKey)
    }
    if (watch.entry.listeners.size === 0) {
      closeFileWatchEntry(watch.entry, false)
    }
  }
}

function releaseWatch(owner: SenderOwner, id: string): void {
  owner.pending.delete(id)
  detachWatch(owner, id)
  releaseIdleOwner(owner)
}

function getSenderOwner(sender: WebContents): SenderOwner {
  const existing = senderOwners.get(sender.id)
  if (existing) {
    return existing
  }
  const lifetime = abortWhenRendererGone(sender)
  const onAbort = (): void => {
    owner.pending.clear()
    for (const id of owner.watches.keys()) {
      detachWatch(owner, id)
    }
    releaseIdleOwner(owner)
  }
  const owner: SenderOwner = {
    senderId: sender.id,
    pending: new Map(),
    watches: new Map(),
    signal: lifetime.signal,
    dispose: () => {
      lifetime.signal.removeEventListener('abort', onAbort)
      lifetime.dispose()
    }
  }
  senderOwners.set(sender.id, owner)
  lifetime.signal.addEventListener('abort', onAbort, { once: true })
  return owner
}

function validateId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw new Error('Invalid file watch id')
  }
  return value
}

export async function watchFile(
  sender: WebContents,
  args: FileWatchArgs,
  store: RuntimeStore
): Promise<FileWatchResult> {
  const id = validateId(args.id)
  if (args.connectionId) {
    return { status: 'unsupported' }
  }
  if (sender.isDestroyed()) {
    return { status: 'unavailable' }
  }
  const owner = getSenderOwner(sender)
  const reservation = Symbol(id)
  owner.pending.set(id, reservation)
  try {
    const target = await guardWslUncPathAccess(args.filePath, async () => {
      const resolved = windowsFsPath(
        await resolveLocalFileRequestPath(args.filePath, args.access, store)
      )
      const realPath = await realpath(resolved).catch(() => resolved)
      if (isUnwatchablePath(resolved) || isUnwatchablePath(realPath)) {
        return { unsupported: (await readSnapshot(resolved)) ?? undefined }
      }
      return { realPath }
    })
    if ('unsupported' in target) {
      return { status: 'unsupported', snapshot: target.unsupported }
    }
    // A release while authorizing cancels this acquire.
    if (owner.pending.get(id) !== reservation || owner.signal.aborted) {
      return { status: 'unavailable' }
    }
    detachWatch(owner, id)
    const entry = acquireFileWatchEntry(target.realPath)
    const listenerKey = `${sender.id}\0${args.filePath}`
    const listener = entry.listeners.get(listenerKey) ?? {
      sender,
      filePath: args.filePath,
      ids: new Set<string>(),
      onClosed: () => {
        for (const closedId of listener.ids) {
          owner.watches.delete(closedId)
        }
        releaseIdleOwner(owner)
      }
    }
    listener.ids.add(id)
    entry.listeners.set(listenerKey, listener)
    owner.watches.set(id, { entry, listenerKey })
    await entry.ready
    if (
      owner.pending.get(id) !== reservation ||
      owner.signal.aborted ||
      sender.isDestroyed() ||
      entry.closed ||
      !entry.last
    ) {
      return { status: 'unavailable' }
    }
    return { status: 'watching', snapshot: entry.last }
  } finally {
    if (owner.pending.get(id) === reservation) {
      owner.pending.delete(id)
    }
    releaseIdleOwner(owner)
  }
}

export function unwatchFile(sender: WebContents, id: unknown): void {
  const owner = senderOwners.get(sender.id)
  if (owner) {
    releaseWatch(owner, validateId(id))
  }
}

export function registerFileWatchHandlers(
  store: RuntimeStore,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('fs:watchFile', (event, args: FileWatchArgs) => watchFile(event.sender, args, store))
  ipc.handle('fs:unwatchFile', (event, id: unknown) => unwatchFile(event.sender, id))
}

export function closeAllFileWatches(): void {
  closeAllFileWatchEntries()
  for (const owner of senderOwners.values()) {
    owner.pending.clear()
    releaseIdleOwner(owner)
  }
}
