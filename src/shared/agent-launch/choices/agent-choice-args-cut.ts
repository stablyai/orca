import { analyzeAgentChoiceWords } from '../permissions/agent-permission-args'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'
import type { ChoiceOccurrence } from './agent-launch-choices'
import type { ChoiceArgsReading, ChoiceArgsSource } from './agent-choice-args-reading'

export type ChoiceCut = Pick<ChoiceOccurrence, 'start' | 'end' | 'replacement'>

/** The arguments without the selected choices, or null unless every grammar proves the rest unchanged. */
export function cutChoiceOccurrences(
  source: ChoiceArgsSource,
  readings: readonly (ChoiceArgsReading | null)[],
  selected: readonly ChoiceCut[]
): string | null {
  const { text, grammars } = source
  if (!selected.length) {
    return text
  }
  const cuts = [...selected].sort((a, b) => a.start - b.start)
  if (cuts.some((cut, index) => index > 0 && cut.start < cuts[index - 1].end)) {
    return null
  }
  const chunks: string[] = []
  let cursor = 0
  for (const { start, end, replacement } of cuts) {
    chunks.push(text.slice(cursor, start), replacement ?? '')
    cursor = end
  }
  chunks.push(text.slice(cursor))
  const args = chunks.join('').trim()
  const proven = readings.every(
    (reading, index) => reading && cutKeepsOtherWords(source, reading, grammars[index], cuts, args)
  )
  return proven ? args : null
}

/** Whether `args` parses to the uncut words, each still in its original role. */
function cutKeepsOtherWords(
  { agent, inventory }: ChoiceArgsSource,
  { parsed, analysis }: ChoiceArgsReading,
  shell: AgentStartupShell,
  cuts: readonly ChoiceCut[],
  args: string
): boolean {
  let cutIndex = 0
  const removed = parsed.spans.map((span) => {
    while (cutIndex < cuts.length && cuts[cutIndex].end <= span.start) {
      cutIndex++
    }
    const cut = cuts[cutIndex]
    return !!cut && span.start >= cut.start && span.end <= cut.end
  })
  const replacements = new Map(cuts.map((cut) => [cut.start, cut.replacement]))
  const expected = parsed.tokens.flatMap((token, index) => {
    if (!removed[index]) {
      return [token]
    }
    const replacement = replacements.get(parsed.spans[index].start)
    if (!replacement) {
      return []
    }
    const words = tokenizeStartupCommand(replacement, shell)
    return words.ok ? words.tokens : []
  })
  const result = tokenizeStartupCommand(args, shell)
  if (
    !result.ok ||
    expected.length !== result.tokens.length ||
    !expected.every((token, index) => token === result.tokens[index])
  ) {
    return false
  }
  const onlyLeadingWordsCut = removed.slice(0, removed.lastIndexOf(true) + 1).every(Boolean)
  if (onlyLeadingWordsCut) {
    return true
  }
  if (analysis.roles.includes('uncertain')) {
    return false
  }
  const cutWords = parsed.tokens.filter((_, index) => removed[index])
  const keptWords = parsed.tokens.filter((_, index) => !removed[index])
  const keptRoles = analysis.roles.filter((_, index) => !removed[index])
  const composed = analyzeAgentChoiceWords(agent, [...cutWords, ...keptWords], inventory)
  return keptRoles.every((role, index) => role === composed.roles[cutWords.length + index])
}
