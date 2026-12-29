import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { quotePosixShellDoubleQuotedApostrophe } from '#shared/shell/launch/shell-argument-quoting'
import type { Translate } from '@/i18n/use-translate'

const AGENT_DEFAULT_ENV_DRAFT_MAX_BYTES = 8 * 1024

export type EnvironmentDraft = { previous: string | null; name: string; value: string }

export function stringifyAgentDefaultEnvDraft(env: Record<string, string>): string {
  return Object.entries(env)
    .map(
      ([name, value]) =>
        `${quoteAgentDefaultEnvDraftWord(name)}=${quoteAgentDefaultEnvDraftWord(value)}`
    )
    .join(' ')
}

// Use quote grouping that preserves literal backslashes without introducing escapes.
function quoteAgentDefaultEnvDraftWord(word: string): string {
  return word && !/[\s'"]/.test(word) ? word : quotePosixShellDoubleQuotedApostrophe(word)
}

export function applyEnvironmentDraft(
  values: Record<string, string>,
  { previous, name, value }: EnvironmentDraft
): Record<string, string> {
  const next = { ...values }
  if (previous !== null) {
    delete next[previous]
  }
  return { ...next, [name]: value }
}

export function environmentDraftError(
  t: Translate,
  draft: EnvironmentDraft,
  names: readonly string[],
  values?: Record<string, string>
): string {
  if (draft.name !== draft.previous) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(draft.name)) {
      return t(
        'settings.agents.invalidVariableName',
        'Use letters, digits and underscores. Start with a letter or underscore.'
      )
    }
    if (names.includes(draft.name)) {
      return t('settings.agents.duplicateVariableName', 'This name is already in use.')
    }
  }
  if (values) {
    const text = stringifyAgentDefaultEnvDraft(applyEnvironmentDraft(values, draft))
    if (isClipboardTextByteLengthOverLimit(text, AGENT_DEFAULT_ENV_DRAFT_MAX_BYTES)) {
      return t(
        'auto.components.settings.AgentsPane.3f1bdf3cb4',
        'Environment variables are too large to save safely.'
      )
    }
  }
  return ''
}
