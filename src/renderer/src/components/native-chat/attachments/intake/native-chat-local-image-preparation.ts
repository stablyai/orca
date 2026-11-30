import { uploadBrowserAgentSessionAttachment } from '@/lib/files/browser-attachment-upload'
import { basename } from '@/lib/path'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  AGENT_IMAGE_MAX_BYTES,
  CLIPBOARD_IMAGE_MAX_PIXELS,
  agentImageNeedsFitting
} from '../../../../../../shared/clipboard/clipboard-image'
import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import { readRasterImageDimensions } from '../../../../../../shared/file-preview/raster-image-dimensions'
import {
  detectImageFileSignature,
  preserveAnimatedImage
} from '../../../../../../shared/file-content/image-file-signature'

const HEADER_BYTES = 64 * 1024
const sourceBuffers = new PrioritySemaphore(2)
const preparingDrafts = new Set<string>()

/** Use bytes the attachment intake already owns. Native paths are prepared by the host. */
export async function prepareNativeChatLocalImage(
  path: string,
  sessionId: string,
  isCurrent: () => boolean,
  file: File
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
    const { size } = file
    if (size === 0 || size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
      return
    }
    const header = new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer())
    const signature = detectImageFileSignature(header)
    if (!signature || preserveAnimatedImage(header, signature.extension, 4096)) {
      return
    }
    const dimensions = readRasterImageDimensions(header)
    if (
      dimensions &&
      (dimensions.width * dimensions.height > CLIPBOARD_IMAGE_MAX_PIXELS ||
        (size <= AGENT_IMAGE_MAX_BYTES && !agentImageNeedsFitting(size, dimensions)))
    ) {
      return
    }
    ensureCurrent()
    const bytes = new Uint8Array(await file.arrayBuffer())
    ensureCurrent()
    const { fitNativeChatAgentImage } = await import('./native-chat-agent-image-fit')
    ensureCurrent()
    const copy = await fitNativeChatAgentImage(bytes, ensureCurrent)
    if (!copy) {
      return
    }
    ensureCurrent()
    const digest = await crypto.subtle.digest('SHA-256', bytes)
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
