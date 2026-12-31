import { isMethodUnknown } from '#shared/older-versions/hosts-before'
import type { Translate } from '../../i18n/mobile-i18n'

// Old hosts may refuse methods at the mobile allowlist before dispatch can report method_not_found; accept both.
export function isMobileMethodUnavailableError(
  code: string | undefined,
  message: string | undefined
): boolean {
  return (
    code === 'forbidden' ||
    code === 'method_not_found' ||
    message?.includes('not available to mobile clients') === true
  )
}

/** What to do about a computer too old to know the call; null for any other error. */
export const missingMethodText = (error: unknown, t: Translate): string | null =>
  isMethodUnknown(error)
    ? t('common.loadError.needsUpdate', 'Update Orca on your computer to use this.')
    : null
