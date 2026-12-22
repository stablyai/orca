import { basename } from 'node:path'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import { isAgentInlineImagePath } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { realpathWithoutArchiveLock } from '../../filesystem/asar-transparent-fs'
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
import { streamCheckedDragTempSource } from './checked-drag-temp-source'
import { DRAG_TEMP_COPY_TIMEOUT_MS } from '../../../shared/file-import/native-file-drop-preparation'
import { rejectOnDropAbort } from './dropped-path-preparation'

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
  const signal = AbortSignal.any([
    renderer,
    AbortSignal.timeout(Math.min(remainingMs, DRAG_TEMP_COPY_TIMEOUT_MS))
  ])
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
      if (original) {
        const [root, actual] = await Promise.all([
          realpathWithoutArchiveLock(attachments.rootDir),
          realpathWithoutArchiveLock(windowsFsPath(approved))
        ])
        const resolved = parseAgentSessionAttachmentStorePath(root, actual)
        if (resolved?.uploadId === original.uploadId && resolved.name === original.name) {
          return path
        }
      }
      const leaf = basename(path)
      const name = /^\.+[^.]+$/.test(leaf) ? `image${leaf}` : leaf
      const source = { sourcePath: path, name, handle, snapshot, size: snapshot.size }
      signal.throwIfAborted()
      return await attachments.storeWith(name, (part) =>
        streamCheckedDragTempSource(source, part, signal)
      )
    } finally {
      await handle.close()
    }
  })
  return rejectOnDropAbort(copy, signal)
}
