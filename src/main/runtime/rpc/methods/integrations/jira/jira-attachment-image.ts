import { encodeJiraImageFrame } from '../../../../../../shared/jira/jira-image-stream-frame'
import { JIRA_IMAGE_CHUNK_BYTES } from '../../../../../../shared/jira/jira-attachment-image'
import { yieldToEventLoop } from '../../../../../../shared/concurrency/event-loop-yield'
import { throwIfSignalAborted } from '../../../../../../shared/concurrency/abort-signal-reason'
import { AttachmentImage } from '../../../../../../shared/rpc-contract/jira/jira-params'
import { defineStreamingMethod } from '../../../core'

export const JIRA_ATTACHMENT_IMAGE_METHODS = [
  defineStreamingMethod({
    name: 'jira.attachmentImage',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: AttachmentImage,
    handler: async ({ reference, transferId }, { sendBinary, signal }, emit) => {
      if (!sendBinary) {
        throw new Error('Jira images require a binary subscription transport.')
      }
      const [
        { attachmentImageGrant, isAttachmentImageGrantCurrent },
        { readGrantedAttachmentImage }
      ] = await Promise.all([
        import('../../../../../jira/attachments/image-grants'),
        import('../../../../../jira/attachments/image-read')
      ])
      const grant = attachmentImageGrant(reference)
      const image = grant && (await readGrantedAttachmentImage(reference, signal))
      if (!image || !grant) {
        throw new Error('Jira image is unavailable. Reload the issue to try again.')
      }
      emit({ type: 'image', mimeType: image.mimeType, byteLength: image.data.byteLength })
      for (let offset = 0; offset < image.data.byteLength; offset += JIRA_IMAGE_CHUNK_BYTES) {
        throwIfSignalAborted(signal)
        if (!isAttachmentImageGrantCurrent(reference, grant)) {
          throw new Error('Jira image access was revoked.')
        }
        const accepted = sendBinary(
          encodeJiraImageFrame(
            transferId,
            offset / JIRA_IMAGE_CHUNK_BYTES,
            image.data.subarray(offset, offset + JIRA_IMAGE_CHUNK_BYTES)
          )
        )
        if (accepted === false || accepted === 'backlogged') {
          throw new Error('Jira image transport closed.')
        }
        await yieldToEventLoop()
      }
      throwIfSignalAborted(signal)
      if (!isAttachmentImageGrantCurrent(reference, grant)) {
        throw new Error('Jira image access was revoked.')
      }
      emit({ type: 'end' })
    }
  })
]
