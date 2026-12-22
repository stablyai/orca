import { basename } from 'node:path'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import { isAgentInlineImagePath } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import {
  lstatWithoutArchiveLock,
  realpathWithoutArchiveLock
} from '../../filesystem/asar-transparent-fs'
import {
  openLocalRegularFile,
  readImageFileSignature
} from '../../filesystem/local-file-io/local-regular-file-read'
import { resolveUserNamedRegularFile } from '../../ipc/filesystem/access/local-file-access-resolution'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  DropCopyError,
  isSameSnapshot,
  streamCheckedDragTempSource
} from './checked-drag-temp-source'
import { DRAG_TEMP_COPY_TIMEOUT_MS } from '../../../shared/file-import/native-file-drop-preparation'
import { MAX_PENDING_DRAG_TEMP_COPIES, rejectOnDropAbort } from './dropped-path-preparation'

let pendingImageCopies = 0

export async function storeLocalChatImage(
  path: string,
  store: RuntimeStore,
  getAttachments: () => Promise<AgentSessionAttachmentStore | null>,
  renderer: AbortSignal,
  remainingMs = DRAG_TEMP_COPY_TIMEOUT_MS
): Promise<string> {
  if (typeof path !== 'string' || !isAgentInlineImagePath(path)) {
    throw new Error('Expected a local chat image')
  }
  renderer.throwIfAborted()
  if (pendingImageCopies >= MAX_PENDING_DRAG_TEMP_COPIES) {
    throw new Error('Too many pending file copies')
  }
  const signal = AbortSignal.any([
    renderer,
    AbortSignal.timeout(Math.min(remainingMs, DRAG_TEMP_COPY_TIMEOUT_MS))
  ])
  pendingImageCopies += 1
  const copy = guardWslUncPathAccess(path, async () => {
    const approved = await resolveUserNamedRegularFile(path, store)
    signal.throwIfAborted()
    const { handle, stats: snapshot } = await openLocalRegularFile(approved)
    try {
      if (
        snapshot.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES ||
        !(await readImageFileSignature(handle))
      ) {
        throw new Error('Cannot store this chat image')
      }
      signal.throwIfAborted()
      const attachments = await rejectOnDropAbort(getAttachments(), signal)
      if (!attachments) {
        throw new Error('Chat attachment storage is unavailable')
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
            throw new DropCopyError('changed')
          }
          return path
        }
      }
      const leaf = basename(path)
      const name = /^\.+[^.]+$/.test(leaf) ? `image${leaf}` : leaf
      const source = { sourcePath: path, name, handle, snapshot, size: snapshot.size }
      signal.throwIfAborted()
      return await attachments.storeWith(
        name,
        async (part) => {
          await streamCheckedDragTempSource(source, part, signal)
          await handle.close()
        },
        signal
      )
    } finally {
      if (handle.fd !== -1) {
        await handle.close()
      }
    }
  }).finally(() => {
    // Even if the caller times out, count the copy until its handle closes.
    pendingImageCopies -= 1
  })
  return rejectOnDropAbort(copy, signal)
}
