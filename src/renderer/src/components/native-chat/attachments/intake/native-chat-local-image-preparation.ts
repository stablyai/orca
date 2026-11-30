import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { uploadBrowserAgentSessionAttachment } from '@/lib/files/browser-attachment-upload'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { basename } from '@/lib/path'
import { readFileInChunks } from '@/runtime/files/reads/runtime-paged-file-read'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  AGENT_IMAGE_MAX_BYTES,
  agentImageNeedsFitting
} from '../../../../../../shared/clipboard/clipboard-image'
import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import { readRasterImageDimensions } from '../../../../../../shared/file-preview/raster-image-dimensions'
import { fitNativeChatAgentImage } from './native-chat-agent-image-fit'

const HEADER_BYTES = 64 * 1024
const sourceBuffers = new PrioritySemaphore(2)
const preparingDrafts = new Set<string>()

type FileInfo = Awaited<ReturnType<typeof window.api.fs.stat>>

/** The path comes from this composer’s picker, drop, or clipboard save. */
export async function prepareNativeChatLocalImage(
  path: string,
  sessionId: string,
  isCurrent: () => boolean,
  knownInfo?: FileInfo
): Promise<void> {
  if (!isCurrent() || preparingDrafts.has(sessionId)) {
    return
  }
  const release = sourceBuffers.tryAcquire()
  if (!release) {
    return
  }
  preparingDrafts.add(sessionId)
  try {
    const ensureCurrent = () => {
      if (!isCurrent()) {
        throw new Error('The attachment was removed')
      }
    }
    ensureCurrent()
    const file = readBrowserAttachmentFile(path)
    const request = { filePath: path, access: userNamedFileAccess() }
    const stat = () => window.api.fs.stat(request)
    const info = file ? undefined : (knownInfo ?? (await stat()))
    const size = file?.size ?? info?.size ?? 0
    if (size === 0 || size > AGENT_SESSION_ATTACHMENT_MAX_BYTES || info?.isDirectory) {
      return
    }
    const readChunk = (offset: number, length: number) => {
      ensureCurrent()
      return window.api.fs.readFileChunk({ ...request, offset, length })
    }
    if (size <= AGENT_IMAGE_MAX_BYTES) {
      const length = Math.min(size, HEADER_BYTES)
      const header = file
        ? new Uint8Array(await file.slice(0, length).arrayBuffer())
        : Uint8Array.from(atob((await readChunk(0, length)).contentBase64), (unit) =>
            unit.charCodeAt(0)
          )
      const dimensions = readRasterImageDimensions(header)
      if (dimensions && !agentImageNeedsFitting(size, dimensions)) {
        return
      }
    }
    ensureCurrent()
    const source = file
      ? { kind: 'ok' as const, bytes: new Uint8Array(await file.arrayBuffer()) }
      : await readFileInChunks(
          { stat, readChunk },
          { maxBytes: AGENT_SESSION_ATTACHMENT_MAX_BYTES }
        )
    if (source.kind !== 'ok') {
      return
    }
    ensureCurrent()
    const copy = await fitNativeChatAgentImage(source.bytes)
    if (!copy) {
      return
    }
    const digest = await crypto.subtle.digest('SHA-256', source.bytes)
    const sha256 = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('')
    const extension = copy.type === 'image/jpeg' ? '.jpg' : '.png'
    const name = basename(path).replace(/\.[^.]+$/, '') + extension
    await uploadBrowserAgentSessionAttachment(
      (method, params, abort) => {
        if (!abort) {
          ensureCurrent()
        }
        return callRuntimeRpc({ kind: 'local' }, method, params)
      },
      sessionId,
      name,
      copy,
      { path, sha256 }
    )
  } catch {
    // An unavailable browser copy leaves the original eligible for host preparation.
  } finally {
    preparingDrafts.delete(sessionId)
    release()
  }
}
