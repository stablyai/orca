import { quoteStartupArg } from '../startup/tui-agent-startup-shell'
import type { ChoiceOccurrence } from './agent-launch-choices'
import type { ChoiceArgsReading, ChoiceArgsSource } from './agent-choice-args-reading'
import type { ChoiceFormMatch } from './agent-choice-form-match'

/** Whether every grammar reads the matched tokens as this choice (`source`), and as the shell
 *  itself would (`owned`). */
export function choiceAgreement(
  { text, grammars }: ChoiceArgsSource,
  readings: readonly ChoiceArgsReading[],
  index: number,
  key: string,
  { count, value, valueType }: ChoiceFormMatch,
  generatedCarriers: readonly ChoiceOccurrence[]
): { source: boolean; owned: boolean } {
  const { parsed } = readings[0]
  const spans = parsed.spans.slice(index, index + count)
  const words = parsed.tokens.slice(index, index + count)
  const isGeneratedCarrier = generatedCarriers.some(
    (entry) =>
      entry.key === key &&
      entry.value === value &&
      entry.valueType === valueType &&
      entry.words.length === words.length &&
      entry.words[0] === words[0] &&
      spans.every(
        (span, offset) =>
          !span.divergesFromShell ||
          text.slice(span.start, span.end) === quoteStartupArg(words[offset], grammars[0])
      )
  )
  const source = readings.every((reading, grammarIndex) => {
    const at = reading.offsets.get(spans[0].start)
    return (
      at !== undefined &&
      reading.parsed.spans[at + count - 1]?.end === spans.at(-1)?.end &&
      words.every(
        (word, offset) =>
          (grammars[grammarIndex] === 'cmd' ||
            !reading.parsed.spans[at + offset]?.divergesFromShell ||
            isGeneratedCarrier) &&
          reading.parsed.tokens[at + offset] === word
      ) &&
      (reading.analysis.optionIndices.has(at) || (key === 'permissionMode' && at === 0)) &&
      (key !== 'permissionMode' ||
        reading.analysis.carrierIndices.every((carrier) => carrier >= at && carrier < at + count))
    )
  })
  const owned =
    source &&
    readings.every((reading) =>
      spans.every((span) => {
        const at = reading.offsets.get(span.start)
        return (
          at !== undefined && (!reading.parsed.spans[at].divergesFromShell || isGeneratedCarrier)
        )
      })
    )
  return { source, owned }
}
