import { translate } from '../../i18n/mobile-i18n'
import { MOBILE_PICKED_FILE_MAX_BYTES } from '../../platform/media-picking/media-picker-contract'

export function mobileFileLimitMessage(fileName: string | null): string {
  return translate('chat.fileAttachment.overLimit', '{{fileName}} is over {{max}} MB', {
    fileName: fileName ?? translate('chat.fileAttachment.thatFile', 'That file'),
    max: Math.floor(MOBILE_PICKED_FILE_MAX_BYTES / (1024 * 1024))
  })
}
