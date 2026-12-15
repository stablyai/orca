import { translate } from '@/i18n/i18n'
import type {
  OpenInAppIconPickFailure,
  OpenInAppIconPickFailureCode
} from '../../../../../shared/editor/launch/open-in-app-icon-pick'

const COPY: Record<OpenInAppIconPickFailureCode, () => string> = {
  unsupportedFormat: () =>
    translate(
      'settings.openInApp.iconPickErrors.unsupportedFormat',
      'App icons must be PNG, JPEG, WebP, or ICO files.'
    ),
  tooLarge: () =>
    translate(
      'settings.openInApp.iconPickErrors.tooLarge',
      'App icon image must be 2MB or smaller.'
    ),
  undecodable: () =>
    translate('settings.openInApp.iconPickErrors.undecodable', 'Could not read that image file.')
}

function isOpenInAppIconPickFailureCode(code: unknown): code is OpenInAppIconPickFailureCode {
  return typeof code === 'string' && Object.hasOwn(COPY, code)
}

/** Unknown or uncoded failures show main's English text. */
export function openInAppIconPickFailureText(failure: OpenInAppIconPickFailure): string {
  return isOpenInAppIconPickFailureCode(failure.errorCode)
    ? COPY[failure.errorCode]()
    : failure.error
}
