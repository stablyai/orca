import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { basename } from 'node:path'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '#shared/agent-session/agent-session-attachments'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import {
  DRAG_TEMP_COPY_TIMEOUT_MS,
  type LocalChatImageRefusalReason,
  type StoreLocalChatImageResult
} from '#shared/file-import/native-file-drop-preparation'
import { isAgentInlineImagePath } from '#shared/native-chat/input/composer/agent-inline-image-types'
import {
  lstatWithoutArchiveLock,
  realpathWithoutArchiveLock,
  statWithoutArchiveLock
} from '../../filesystem/asar-transparent-fs'
import {
  NOT_A_REGULAR_FILE_MESSAGE,
  openLocalRegularFile,
  readImageFileSignature
} from '../../filesystem/local-file-io/local-regular-file-read'
import { resolveLocalFileRequestPath } from '../../filesystem/access/local-file-access-resolution'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import { WslBridgeOfflineError } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { errorCode, isSameSnapshot, streamCheckedDragTempSource } from './checked-drag-temp-source'
import { MAX_PENDING_DRAG_TEMP_COPIES, rejectOnDropAbort } from './dropped-path-preparation'

// Bounded backlog absorbs overlapping 4-wide drops across panes without unbounded IPC queueing.
const MAX_QUEUED_LOCAL_CHAT_IMAGE_COPIES = 64
const imageCopySlots = new PrioritySemaphore(MAX_PENDING_DRAG_TEMP_COPIES)

async function classifyOpenFailure(
  approvedPath: string,
  error: unknown
): Promise<LocalChatImageRefusalReason | 'failed'> {
  if (error instanceof Error && error.message === NOT_A_REGULAR_FILE_MESSAGE) {
    return 'failed'
  }
  const code = errorCode(error)
  if (code === 'EISDIR') {
    return 'failed'
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return 'missing'
  }
  if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
    const stats = await statWithoutArchiveLock(windowsFsPath(approvedPath)).catch(() => null)
    if (stats?.isDirectory()) {
      return 'failed'
    }
  }
  return 'permission-denied'
}

export async function storeLocalChatImage(
  path: string,
  store: RuntimeStore,
  getAttachments: () => Promise<AgentSessionAttachmentStore | null>,
  renderer: AbortSignal,
  remainingMs = DRAG_TEMP_COPY_TIMEOUT_MS
): Promise<StoreLocalChatImageResult> {
  if (typeof path !== 'string' || !isAgentInlineImagePath(path)) {
    throw new Error('Expected a local chat image')
  }
  renderer.throwIfAborted()
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { ok: false, reason: 'failed' }
  }
  if (imageCopySlots.pendingCount >= MAX_QUEUED_LOCAL_CHAT_IMAGE_COPIES) {
    return { ok: false, reason: 'failed' }
  }
  const timeout = new AbortController()
  const timer = setTimeout(
    () => timeout.abort(new Error('Copying the chat image took too long')),
    Math.min(remainingMs, DRAG_TEMP_COPY_TIMEOUT_MS)
  )
  const signal = AbortSignal.any([renderer, timeout.signal])
  let releaseSlot: () => void
  try {
    releaseSlot = await imageCopySlots.acquire(0, signal)
  } catch (error) {
    clearTimeout(timer)
    if (renderer.aborted) {
      throw error
    }
    return { ok: false, reason: 'failed' }
  }
  if (signal.aborted) {
    clearTimeout(timer)
    releaseSlot()
    if (renderer.aborted) {
      throw renderer.reason
    }
    return { ok: false, reason: 'failed' }
  }
  const copy = guardWslUncPathAccess(path, async (): Promise<StoreLocalChatImageResult> => {
    let approved: string
    try {
      approved = await resolveLocalFileRequestPath(path, { kind: 'user-file' }, store)
    } catch {
      signal.throwIfAborted()
      return { ok: false, reason: 'permission-denied' }
    }
    signal.throwIfAborted()
    let opened: { handle: FileHandle; stats: Stats }
    try {
      opened = await openLocalRegularFile(approved)
    } catch (error) {
      signal.throwIfAborted()
      return { ok: false, reason: await classifyOpenFailure(approved, error) }
    }
    const { handle, stats: snapshot } = opened
    try {
      signal.throwIfAborted()
      if ((snapshot.mode & 0o444) === 0) {
        return { ok: false, reason: 'permission-denied' }
      }
      if (snapshot.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        return { ok: false, reason: 'over-limit' }
      }
      if (!(await readImageFileSignature(handle))) {
        return { ok: false, reason: 'failed' }
      }
      signal.throwIfAborted()
      const attachments = await rejectOnDropAbort(getAttachments(), signal)
      if (!attachments) {
        return { ok: false, reason: 'failed' }
      }
      const original = parseAgentSessionAttachmentStorePath(attachments.rootDir, path)
      if (original && snapshot.ino !== 0) {
        const [root, actual] = await Promise.all([
          realpathWithoutArchiveLock(attachments.rootDir),
          realpathWithoutArchiveLock(windowsFsPath(approved))
        ])
        const resolved = parseAgentSessionAttachmentStorePath(root, actual)
        if (resolved?.uploadId === original.uploadId && resolved.name === original.name) {
          const current = await lstatWithoutArchiveLock(windowsFsPath(path))
          signal.throwIfAborted()
          if (
            !current.isFile() ||
            current.ctimeMs !== snapshot.ctimeMs ||
            !isSameSnapshot(snapshot, current)
          ) {
            return { ok: false, reason: 'failed' }
          }
          return { ok: true, path }
        }
      }
      const leaf = basename(path)
      const name = /^\.+[^.]+$/.test(leaf) ? `image${leaf}` : leaf
      const source = { sourcePath: path, name, handle, snapshot, size: snapshot.size }
      signal.throwIfAborted()
      const saved = await attachments.storeWith(
        name,
        async (part) => {
          await streamCheckedDragTempSource(source, part, signal)
          await handle.close()
        },
        signal
      )
      return { ok: true, path: saved }
    } catch (error) {
      if (renderer.aborted) {
        throw error
      }
      return { ok: false, reason: 'failed' }
    } finally {
      if (handle.fd !== -1) {
        await handle.close()
      }
    }
  })
    .catch((error): StoreLocalChatImageResult => {
      if (renderer.aborted) {
        throw error
      }
      if (error instanceof WslBridgeOfflineError) {
        return { ok: false, reason: 'wsl-offline', distro: error.distro }
      }
      return { ok: false, reason: timeout.signal.aborted ? 'failed' : 'permission-denied' }
    })
    .finally(() => {
      clearTimeout(timer)
      // Even if the caller times out, keep the slot until the copy closes its handle.
      releaseSlot()
    })
  return rejectOnDropAbort(copy, signal).catch((error): StoreLocalChatImageResult => {
    if (renderer.aborted) {
      throw error
    }
    return { ok: false, reason: 'failed' }
  })
}
