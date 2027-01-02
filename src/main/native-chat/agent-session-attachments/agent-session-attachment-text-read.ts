import { readSnapshotFileRange } from '../../filesystem/local-file-io/local-file-range-read'
import { openAuthorizedDocPreviewTarget } from '../../../shared/document-preview/doc-preview-file-access'
import { validateFileRangeRequest } from '../../../shared/file-content/file-range-read'
import { remoteRpcResultExceedsContentBudget } from '../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import type {
  AttachmentTextChunk,
  AttachmentTextRequest
} from '../../../shared/attachment-text/attachment-text-source'
import { parseAgentSessionAttachmentStorePath } from './agent-session-attachment-references'

export async function readAttachmentTextChunk(
  root: string,
  request: AttachmentTextRequest,
  maxContentBytes?: number
): Promise<AttachmentTextChunk> {
  validateFileRangeRequest(request.offset, request.length)
  if (
    request.path.split(/[\\/]/).includes('..') ||
    !parseAgentSessionAttachmentStorePath(root, request.path)
  ) {
    throw new Error('Not a committed chat attachment')
  }
  const { handle, canonicalTarget } = await openAuthorizedDocPreviewTarget({
    boundaryPath: root,
    entryPath: request.path,
    targetPath: request.path,
    implicitRootPath: null,
    authorizedRootPaths: []
  })
  try {
    const reply = await readSnapshotFileRange(
      handle,
      canonicalTarget,
      request,
      AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES
    )
    if (
      maxContentBytes !== undefined &&
      remoteRpcResultExceedsContentBudget(reply, maxContentBytes, ['contentBase64'])
    ) {
      throw new Error('Attachment reply is too large. Try again with a smaller chunk.')
    }
    return reply
  } finally {
    await handle.close()
  }
}
