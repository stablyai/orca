import { MOBILE_PUSH_PROMPT_CATEGORY } from '../../../../src/shared/notifications/mobile-push-contract'

/** Same ids the iOS Allow/Deny actions use, so a tap means the same thing on both phones. */
export const PROMPT_ACTION_ID = {
  allow: 'allow',
  deny: 'deny',
  open: 'open'
} as const

export type PromptDecision = typeof PROMPT_ACTION_ID.allow | typeof PROMPT_ACTION_ID.deny

/** The gateway copies this to `categoryId` on the FCM data message. */
export const PROMPT_ACTION_CATEGORY = MOBILE_PUSH_PROMPT_CATEGORY

export function isPromptDecision(actionIdentifier: unknown): actionIdentifier is PromptDecision {
  return actionIdentifier === PROMPT_ACTION_ID.allow || actionIdentifier === PROMPT_ACTION_ID.deny
}
