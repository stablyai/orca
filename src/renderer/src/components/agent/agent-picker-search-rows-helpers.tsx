import { Check } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { translateClaudeBuiltinModelDescription } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import { translateGrokBuiltinModelDescription } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-grok'
import type { MatchRange } from '../../../../shared/palette-match/normalized-text'
import type { AgentPickerSetup } from '../../../../shared/agent-launch/picker/agent-launch-picker-search'

export const choiceCheck = (checked: boolean | undefined) =>
  checked ? <Check className="ml-auto size-3.5 shrink-0 text-muted-foreground" /> : null

export const matchRanges = (text: string, pattern: RegExp | null): MatchRange[] =>
  pattern
    ? [...text.matchAll(pattern)].map((match) => ({
        start: match.index,
        end: match.index + match[0].length
      }))
    : []

/** One agent's results that share a visible name (one model from two providers) show their source. */
export function duplicateResultDetails(
  results: readonly AgentPickerSetup[],
  t: Translate
): ReadonlyMap<AgentPickerSetup, string> {
  const key = (setup: AgentPickerSetup) =>
    `${setup.entry.agent}\u0000${setup.model.label}\u0000${setup.choices.options?.effort ?? ''}`
  const counts = new Map<string, number>()
  for (const setup of results) {
    counts.set(key(setup), (counts.get(key(setup)) ?? 0) + 1)
  }
  return new Map(
    results
      .filter((setup) => (counts.get(key(setup)) ?? 0) > 1)
      .map((setup) => {
        const rawDescription = setup.model.description?.trim()
        const description =
          setup.entry.agent === 'claude'
            ? translateClaudeBuiltinModelDescription(setup.model.id, rawDescription, t)
            : setup.entry.agent === 'grok'
              ? translateGrokBuiltinModelDescription(setup.model.id, rawDescription, t)
              : rawDescription
        return [setup, description || setup.model.id]
      })
  )
}
