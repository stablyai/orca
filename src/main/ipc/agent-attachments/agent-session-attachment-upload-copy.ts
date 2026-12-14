import { englishTranslate, type CopyTranslate } from '../../../shared/i18n/english-translate'
export { uploadOverLimitMessage } from '../../../shared/agent-session/agent-session-attachments'

export const attachmentUploadHostStoppedReceivingMessage = (
  translate: CopyTranslate = englishTranslate
): string =>
  translate(
    'nativeChat.attachments.upload.hostStoppedReceiving',
    'The host stopped receiving the attachment.'
  )

export const attachmentUploadConnectionChangedMessage = (
  translate: CopyTranslate = englishTranslate
): string =>
  translate(
    'nativeChat.attachments.upload.connectionChanged',
    'The connection to the host changed during the attachment upload.'
  )

export const attachmentUploadConnectionClosedMessage = (
  translate: CopyTranslate = englishTranslate
): string =>
  translate(
    'nativeChat.attachments.upload.connectionClosed',
    'The connection to the host closed during the attachment upload.'
  )

export const attachmentUploadUnexpectedReplyMessage = (
  translate: CopyTranslate = englishTranslate
): string =>
  translate(
    'nativeChat.attachments.upload.unexpectedReply',
    'The host sent an unexpected attachment upload reply.'
  )

export const attachmentUploadHostRestartedMessage = (
  translate: CopyTranslate = englishTranslate
): string =>
  translate(
    'nativeChat.attachments.upload.hostRestarted',
    'The host restarted during the attachment upload.'
  )
