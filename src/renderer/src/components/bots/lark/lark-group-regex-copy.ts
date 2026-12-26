// Localized validation and host-error messages for Feishu/Lark group regex triggers.
import {
  LARK_GROUP_REGEX_MAX_PATTERN_LENGTH,
  type LarkGroupRegexErrorCode
} from '#shared/lark/lark-group-regex-matcher'
import {
  LARK_GROUP_REGEX_ERROR_PREFIX,
  LARK_GROUP_REGEX_MAX_RULES
} from '#shared/lark/lark-group-regex-rules'
import { errorMessage } from '#shared/errors/error-message'

export type LarkGroupRegexUiErrorCode =
  | LarkGroupRegexErrorCode
  | 'rules_limit'
  | 'app_not_linked'
  | 'rule_exists'
  | 'rule_not_found'
  | 'rule_changed'

type TranslateFn = (key: string, defaultValue: string, options?: Record<string, unknown>) => string

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set<LarkGroupRegexUiErrorCode>([
  'empty',
  'too_long',
  'invalid_syntax',
  'unsupported_feature',
  'unsafe_pattern',
  'matches_empty',
  'rules_limit',
  'app_not_linked',
  'rule_exists',
  'rule_not_found',
  'rule_changed'
])

export function isStaleLarkGroupRegexErrorCode(code: LarkGroupRegexUiErrorCode | null): boolean {
  return code === 'rule_exists' || code === 'rule_not_found' || code === 'rule_changed'
}

/** Extracts a typed `lark_group_regex_*` code from a host RPC error if present. */
export function extractLarkGroupRegexErrorCode(error: unknown): LarkGroupRegexUiErrorCode | null {
  const message = errorMessage(error)
  const idx = message.indexOf(LARK_GROUP_REGEX_ERROR_PREFIX)
  if (idx === -1) {
    return null
  }
  const rest = message.slice(idx + LARK_GROUP_REGEX_ERROR_PREFIX.length)
  const token = /^[a-z_]+/.exec(rest)?.[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed by KNOWN_ERROR_CODES membership.
  return token && KNOWN_ERROR_CODES.has(token) ? (token as LarkGroupRegexUiErrorCode) : null
}

/** Human-readable localized error text for a regex validation or save failure. */
export function describeLarkGroupRegexError(
  code: LarkGroupRegexUiErrorCode,
  t: TranslateFn
): string {
  switch (code) {
    case 'empty':
      return t('bots.lark.regexTriggers.error.empty', 'Enter a regular expression pattern.')
    case 'too_long':
      return t(
        'bots.lark.regexTriggers.error.tooLong',
        'Pattern must be {{max}} characters or fewer.',
        { max: LARK_GROUP_REGEX_MAX_PATTERN_LENGTH }
      )
    case 'invalid_syntax':
      return t(
        'bots.lark.regexTriggers.error.invalidSyntax',
        'Invalid regular expression syntax. Check brackets, escapes, and quantifiers.'
      )
    case 'unsupported_feature':
      return t(
        'bots.lark.regexTriggers.error.unsupportedFeature',
        'Lookarounds, backreferences, and inline flags are not supported here.'
      )
    case 'unsafe_pattern':
      return t(
        'bots.lark.regexTriggers.error.unsafePattern',
        'Pattern is too complex or may backtrack heavily. Simplify nested repetitions.'
      )
    case 'matches_empty':
      return t(
        'bots.lark.regexTriggers.error.matchesEmpty',
        'Pattern cannot match empty messages. Check for a trailing | or .*.'
      )
    case 'rules_limit':
      return t(
        'bots.lark.regexTriggers.error.rulesLimit',
        'At most {{max}} group regex triggers can be configured for one bot.',
        { max: LARK_GROUP_REGEX_MAX_RULES }
      )
    case 'app_not_linked':
      return t(
        'bots.lark.regexTriggers.error.appNotLinked',
        'This Feishu / Lark app is no longer connected to this bot.'
      )
    case 'rule_exists':
      return t(
        'bots.lark.regexTriggers.error.ruleExists',
        'A regex trigger already exists for this group. Refresh and review the latest rule.'
      )
    case 'rule_not_found':
      return t(
        'bots.lark.regexTriggers.error.ruleNotFound',
        'This group regex trigger was removed or replaced in another session. Refresh and review the latest rules.'
      )
    case 'rule_changed':
      return t(
        'bots.lark.regexTriggers.error.ruleChanged',
        'This group regex trigger changed or was replaced in another session. Refresh and review the latest rule.'
      )
  }
}
