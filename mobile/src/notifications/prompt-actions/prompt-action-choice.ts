import {
  MOBILE_PUSH_PROMPT_ROLES,
  type MobilePushPrompt,
  type MobilePushPromptOption
} from '../../../../src/shared/notifications/mobile-push-contract'
import type { PromptDecision } from './prompt-action-ids'

function readOption(value: unknown): MobilePushPromptOption | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const { optionId, label, role } = value as Record<string, unknown>
  if (
    typeof optionId !== 'string' ||
    optionId.length === 0 ||
    typeof label !== 'string' ||
    typeof role !== 'string' ||
    !(MOBILE_PUSH_PROMPT_ROLES as readonly string[]).includes(role)
  ) {
    return null
  }
  return { optionId, label, role: role as MobilePushPromptOption['role'] }
}

/** FCM data is string-valued, so `prompt` may arrive as JSON text. APNs sends the object. */
export function readPushPrompt(value: unknown): MobilePushPrompt | null {
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const { promptId, options } = parsed as Record<string, unknown>
  if (typeof promptId !== 'string' || promptId.length === 0 || !Array.isArray(options)) {
    return null
  }
  const read = options.map(readOption)
  if (read.length === 0 || read.some((option) => option === null)) {
    return null
  }
  return { promptId, options: read as MobilePushPromptOption[] }
}

/**
 * The option a one-tap Allow or Deny sends, or null when the prompt is not a plain pair.
 * Allow only ever maps to a single `approve` option. `approve-always` and menus with several
 * choices are never answered from a notification, so the user opens the phone for those.
 */
export function optionForDecision(
  prompt: MobilePushPrompt,
  decision: PromptDecision
): MobilePushPromptOption | null {
  const role = decision === 'allow' ? 'approve' : 'deny'
  const matches = prompt.options.filter((option) => option.role === role)
  return matches.length === 1 ? matches[0] : null
}
