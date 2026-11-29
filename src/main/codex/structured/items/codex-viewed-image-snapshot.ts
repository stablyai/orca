import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { openAuthorizedDocPreviewTarget } from '../../../../shared/document-preview/doc-preview-file-access'
import { detectImageFileSignature } from '../../../../shared/file-content/image-file-signature'
import { readNodeFileHandleWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { assertRasterImagePreviewWithinLimits } from '../../../../shared/file-preview/raster-image-preview-limits'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { nativeChatScratchFolderFor } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { LOCAL_PREVIEWABLE_BINARY_MAX_BYTES } from '../../../runtime/files/file-preview-budget'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { imagePath } from './codex-image-item-translation'
import { readCodexThreadItem } from './codex-thread-item-identity'

const MAX_CONCURRENT_SNAPSHOTS = 4
let activeSnapshots = 0

/** View events name mutable files. Snapshot only Orca-owned storage for the same chat. */
export function snapshotCodexViewedImage(
  sessionId: string,
  method: string,
  params: unknown
): Promise<unknown> | null {
  if (method !== 'item/completed') {
    return null
  }
  const record = readRecord(params)
  const item = readCodexThreadItem(record.item)
  const path = item?.type === 'imageView' ? imagePath(item, 'path') : null
  const store = getAgentSessionAttachmentStore()
  if (!item || !path || !isAbsolute(path) || !store) {
    return null
  }
  const stateDirectory = dirname(store.rootDir)
  const targetPath = resolve(path)
  const scope = nativeChatScratchFolderFor(stateDirectory, sessionId)
  if (!isDescendantOrEqualExact(targetPath, scope)) {
    return null
  }
  const withPath = (snapshotPath: string | null) => ({
    ...record,
    item: { ...item, path: snapshotPath }
  })
  if (activeSnapshots >= MAX_CONCURRENT_SNAPSHOTS) {
    return Promise.resolve(withPath(null))
  }

  activeSnapshots += 1
  return readViewedImage(stateDirectory, scope, targetPath)
    .then(({ buffer, extension }) => withPath(store.storeContent(buffer, extension)))
    .catch(() => withPath(null))
    .finally(() => {
      activeSnapshots -= 1
    })
}

async function readViewedImage(stateDirectory: string, scope: string, targetPath: string) {
  const { handle, canonicalTarget, stats } = await openAuthorizedDocPreviewTarget({
    boundaryPath: stateDirectory,
    entryPath: targetPath,
    targetPath,
    implicitRootPath: null,
    authorizedRootPaths: []
  })
  try {
    const expectedRoot = join(await realpath(stateDirectory), relative(stateDirectory, scope))
    if (!isDescendantOrEqualExact(canonicalTarget, expectedRoot)) {
      throw new Error('Image path escaped the chat storage directory')
    }
    const { buffer } = await readNodeFileHandleWithinLimit(
      handle,
      LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
    )
    const current = await handle.stat()
    const signature = detectImageFileSignature(buffer)
    if (
      !signature ||
      buffer.length !== stats.size ||
      stats.mtimeMs !== current.mtimeMs ||
      stats.ctimeMs !== current.ctimeMs
    ) {
      throw new Error('Could not capture a stable image')
    }
    assertRasterImagePreviewWithinLimits(buffer, signature.mimeType)
    return { buffer, extension: `.${signature.extension}` }
  } finally {
    await handle.close()
  }
}
