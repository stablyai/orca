import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function nativeChatNothingToReportLabel(t: Translate = translate): string {
  return t('bots.chat.nothingToReport', 'Nothing to report')
}
