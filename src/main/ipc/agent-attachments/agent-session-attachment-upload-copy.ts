import { translateMain } from '../../i18n/main-i18n'
import { formatByteCeiling } from '../runtime-transfers/runtime-import-limits'

export const attachmentUploadHostStoppedReceivingMessage = (): string =>
  translateMain(
    'nativeChat.attachments.upload.hostStoppedReceiving',
    'The host stopped receiving the attachment.'
  )

export const attachmentUploadConnectionChangedMessage = (): string =>
  translateMain(
    'nativeChat.attachments.upload.connectionChanged',
    'The connection to the host changed during the attachment upload.'
  )

export const attachmentUploadConnectionClosedMessage = (): string =>
  translateMain(
    'nativeChat.attachments.upload.connectionClosed',
    'The connection to the host closed during the attachment upload.'
  )

export const attachmentUploadUnexpectedReplyMessage = (): string =>
  translateMain(
    'nativeChat.attachments.upload.unexpectedReply',
    'The host sent an unexpected attachment upload reply.'
  )

export const attachmentUploadHostRestartedMessage = (): string =>
  translateMain(
    'nativeChat.attachments.upload.hostRestarted',
    'The host restarted during the attachment upload.'
  )

export const attachmentUploadOverLimitMessage = (
  fileName: string,
  byteLength: number,
  maxBytes: number
): string =>
  translateMain(
    'nativeChat.attachments.upload.overLimit',
    "'{{fileName}}' is {{fileSize}}, over the {{limit}} chat attachment limit",
    {
      fileName,
      fileSize: formatByteCeiling(byteLength),
      limit: formatByteCeiling(maxBytes)
    }
  )
