import { viewedImageCopyName, viewedImageFile, viewedImageScope } from './codex-viewed-image-source'
import type { Stats } from 'node:fs'
import { access, lstat, realpath } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { openAuthorizedDocPreviewTarget } from '#shared/document-preview/doc-preview-file-access'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { readNodeFileHandleWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { assertRasterImagePreviewWithinLimits } from '#shared/file-preview/raster-image-preview-limits'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { LOCAL_PREVIEWABLE_BINARY_MAX_BYTES } from '../../../runtime/files/file-preview-budget'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { imagePath } from './codex-image-item-translation'
import { readCodexThreadItem } from './codex-thread-item-identity'

const snapshotReads = new PrioritySemaphore(4)

/** View events name mutable files. Keep a stable copy before cleanup can remove it. */
export function snapshotCodexViewedImage(
  sessionId: string,
  method: string,
  params: unknown,
  receivedAt: number
): Promise<unknown> | null {
  if (method !== 'item/completed') {
    return null
  }
  const record = readRecord(params)
  const item = readCodexThreadItem(record.item)
  const path = item?.type === 'imageView' ? imagePath(item, 'path') : null
  const store = getAgentSessionAttachmentStore()
  if (!item || !path || !store) {
    return null
  }
  const stateDirectory = dirname(store.rootDir)
  const targetPath = viewedImageFile(path)
  const location = targetPath && viewedImageScope(stateDirectory, sessionId, targetPath)
  if (!location || !targetPath) {
    return null
  }
  const withPath = (snapshotPath: string | null) => ({
    ...record,
    item: { ...item, path: snapshotPath }
  })
  // Allow both Windows rename retries, then resume chat even if the I/O slot is still busy.
  const deadline = AbortSignal.timeout(3_000)
  const fallback = location.boundary === stateDirectory ? null : path
  let pendingCopy: string | undefined
  const snapshot = snapshotReads.acquire(0, deadline).then(async (release) => {
    try {
      const image = await readViewedImage(location.boundary, location.scope, targetPath, receivedAt)
      if (!image) {
        return withPath(path)
      }
      deadline.throwIfAborted()
      const copy = store.storeContent(
        image.buffer,
        image.extension,
        viewedImageCopyName(targetPath)
      )
      // Preview readers already wait for a pending write, even if chat has to resume first.
      pendingCopy = copy
      await store.whenWritten(copy)
      pendingCopy = undefined
      await access(copy)
      return withPath(copy)
    } finally {
      release()
    }
  })
  return waitForPromiseWithSignal(snapshot, deadline).catch(() =>
    withPath(deadline.aborted && pendingCopy ? pendingCopy : fallback)
  )
}

/** Null when the live file must do: it is outside the chat's folder or too large for the store. */
async function readViewedImage(
  boundary: string,
  scope: string,
  targetPath: string,
  receivedAt: number
) {
  const temporary = boundary === scope
  const expectedRoot = join(await realpath(boundary), relative(boundary, scope))
  const expectedTarget = await realpath(targetPath)
  if (
    !isDescendantOrEqualExact(expectedTarget, expectedRoot) ||
    (temporary && expectedTarget !== join(expectedRoot, relative(scope, targetPath)))
  ) {
    return null
  }
  if (temporary && !(await lstat(targetPath)).isFile()) {
    return null
  }
  const { handle, canonicalTarget, stats } = await openAuthorizedDocPreviewTarget({
    boundaryPath: boundary,
    entryPath: targetPath,
    targetPath,
    implicitRootPath: null,
    authorizedRootPaths: []
  })
  try {
    // Read after opening, so a link pointed at another file before the open shows its new ctime.
    const link = await lstat(targetPath)
    // Changes in the receipt millisecond cannot be ordered against this event.
    if (
      canonicalTarget !== expectedTarget ||
      (temporary && (stats.nlink !== 1 || (process.getuid && stats.uid !== process.getuid()))) ||
      Math.max(stats.ctimeMs, stats.mtimeMs, link.ctimeMs) >= receivedAt
    ) {
      throw new Error('Could not identify the viewed image version at receipt')
    }
    if (stats.size > LOCAL_PREVIEWABLE_BINARY_MAX_BYTES) {
      return null
    }
    const { buffer } = await readNodeFileHandleWithinLimit(
      handle,
      LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
    )
    const current = await handle.stat()
    const signature = detectImageFileSignature(buffer)
    if (!signature || buffer.length !== stats.size || !sameVersion(stats, current)) {
      throw new Error('Could not capture a stable image')
    }
    assertRasterImagePreviewWithinLimits(buffer, signature.mimeType)
    return { buffer, extension: `.${signature.extension}` }
  } finally {
    await handle.close()
  }
}

function sameVersion(first: Stats, second: Stats): boolean {
  return (
    first.dev === second.dev &&
    first.ino === second.ino &&
    first.size === second.size &&
    first.mtimeMs === second.mtimeMs &&
    first.ctimeMs === second.ctimeMs
  )
}
