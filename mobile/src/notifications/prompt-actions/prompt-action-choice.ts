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

// CLIs label wider grants as "Yes, and don't ask again for ...", "Yes, allow all edits this
// session" or "... for this project". The host tags those `approve`, so the label is checked too.
const BROAD_SCOPE_LABEL =
  /\b(always|don'?t ask|do not ask|ask again|again|all|every|any|session|project|remember|forever|permanently|from now on)\b/i

/** True when the label reads like a grant wider than this one request. */
export function labelSignalsBroaderScope(label: string): boolean {
  return BROAD_SCOPE_LABEL.test(label)
}

/**
 * The option a one-tap Allow or Deny sends, or null when the prompt is not a plain pair.
 * Allow only ever maps to a single `approve` option whose label is not a wider grant.
 * `approve-always`, "don't ask again" style labels and menus with several approve choices are
 * never answered from a notification, so the user opens the phone for those.
 */
export function optionForDecision(
  prompt: MobilePushPrompt,
  decision: PromptDecision
): MobilePushPromptOption | null {
  const role = decision === 'allow' ? 'approve' : 'deny'
  const matches = prompt.options.filter((option) => option.role === role)
  if (matches.length !== 1) {
    return null
  }
  const [match] = matches
  // Deny is never widened by its label. Allow must not grant more than this one request.
  if (decision === 'allow' && labelSignalsBroaderScope(match.label)) {
    return null
  }
  return match
}
