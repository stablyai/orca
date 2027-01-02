import type { BrowserPasswordGuestCapture } from '#shared/browser/passwords/browser-passwords-types'
import {
  samePasswordInput,
  webEndpoint
} from '#shared/browser/passwords/browser-password-same-form'

export type CompetingForm = {
  origin: string
  formSignature: string
  action: string | null
  pendingDestination?: string | null
}

export type PendingCapture = {
  origin: string
  capture: BrowserPasswordGuestCapture
}

type AttemptScope = {
  origin: string
  capture: BrowserPasswordGuestCapture
  competingForm?: CompetingForm
}

export function endpoint(
  capture: Pick<BrowserPasswordGuestCapture, 'action' | 'submitterAction'>
): string | null {
  const { action, submitterAction: url = action } = capture
  return webEndpoint(url)
}

export function requiredAction(
  current: BrowserPasswordGuestCapture,
  other: BrowserPasswordGuestCapture | { action: string | null; formSignature?: never } | undefined,
  previous?: string | null
): string | null | undefined {
  if (
    !other ||
    ('password' in other &&
      samePasswordInput(current, other) &&
      current.submitterAction === other.submitterAction)
  ) {
    return previous
  }
  // Keep one action, never the previous login. More competitors make the redirect ambiguous.
  if (previous !== undefined) {
    return null
  }
  const action = endpoint(current)
  const competing = endpoint(other)
  return competing && action !== competing ? action : null
}

export function hasSecret(capture: BrowserPasswordGuestCapture): boolean {
  return Boolean(capture.password || capture.newPassword)
}

export function isSameAttemptForm(
  attempt: Pick<AttemptScope, 'origin' | 'capture'>,
  origin: string,
  formSignature: string
): boolean {
  return attempt.origin === origin && attempt.capture.formSignature === formSignature
}

export function isMatchingPendingCapture(
  attempt: Pick<AttemptScope, 'origin' | 'capture'>,
  pending: PendingCapture | null
): boolean {
  return (
    pending !== null &&
    pending.origin === attempt.origin &&
    samePasswordInput(attempt.capture, pending.capture)
  )
}

export function isRecordedCompetingForm(
  attempt: AttemptScope,
  pending: PendingCapture | null
): boolean {
  const recorded = attempt.competingForm
  return (
    recorded !== undefined &&
    pending !== null &&
    !isSameAttemptForm(attempt, recorded.origin, recorded.formSignature) &&
    recorded.origin === pending.origin &&
    recorded.formSignature === pending.capture.formSignature &&
    recorded.action === endpoint(pending.capture)
  )
}
