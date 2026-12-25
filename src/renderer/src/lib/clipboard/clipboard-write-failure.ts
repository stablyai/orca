import {
  SupersededClipboardWriteError,
  isClipboardTextWriteTooLargeError
} from '../../../../shared/clipboard/clipboard-text'
import { translate } from '@/i18n/i18n'

/** A newer copy already replaced this pending web write: the older copy did not fail. */
export function isSupersededClipboardWriteError(error: unknown): boolean {
  return error instanceof SupersededClipboardWriteError
}

/** Show only known safe reasons; native/platform details in unknown write failures remain in main-process logs. */
export function describeClipboardWriteFailure(error: unknown): string | undefined {
  if (isClipboardTextWriteTooLargeError(error)) {
    return translate('auto.lib.clipboardWriteFailure.tooLarge', 'The text is too large to copy.')
  }
  return undefined
}
