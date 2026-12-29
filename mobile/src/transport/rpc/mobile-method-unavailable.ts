import {
  isMethodMissing,
  type HostsBefore
} from '../../../../src/shared/older-versions/hosts-before'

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

/** Whether a phone's host lacks the method (see `isMethodMissing`). A `forbidden` for any other reason is a real refusal. */
export function isMethodMissingForPhone(
  error: { code?: string; message?: string } | undefined,
  before: HostsBefore
): boolean {
  return (
    isMethodMissing(error, before) ||
    (error?.code === 'forbidden' &&
      Boolean(error.message?.toLowerCase().includes('not available to mobile clients')))
  )
}
