import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const ParagraphElementSchema = lazyZodSchema(() => {
  const suggestions = {
    suggestedInsertionIds: z.array(z.string()).optional(),
    suggestedDeletionIds: z.array(z.string()).optional()
  }
  const styled = {
    ...suggestions,
    textStyle: z.object({ strikethrough: z.boolean().optional() }).optional().catch(undefined)
  }
  return z.object({
    startIndex: z.number().optional(),
    textRun: z.object({ content: z.string().optional(), ...styled }).optional(),
    footnoteReference: z
      .object({
        footnoteId: z.string().optional(),
        footnoteNumber: z.string().optional(),
        ...suggestions
      })
      .optional(),
    person: z
      .object({
        personProperties: z.object({ name: z.string().optional(), email: z.string() }),
        ...styled
      })
      .optional()
      .catch(undefined),
    richLink: z
      .object({
        richLinkProperties: z.object({ title: z.string(), uri: z.string() }),
        ...styled
      })
      .optional()
      .catch(undefined),
    dateElement: z
      .object({
        dateElementProperties: z.object({ displayText: z.string().optional() }),
        ...styled
      })
      .optional()
      .catch(undefined)
  })
})

export type ParagraphElement = z.infer<typeof ParagraphElementSchema>

function labeledValue(label: string | undefined, value: string): string {
  return label && label !== value ? `${label} (${value})` : value
}

function elementText(part: ParagraphElement): string {
  if (part.textRun) {
    return (part.textRun.content ?? '').replace(/\n$/, '')
  }
  if (part.person) {
    const { name, email } = part.person.personProperties
    return labeledValue(name, email)
  }
  if (part.richLink) {
    const { title, uri } = part.richLink.richLinkProperties
    return labeledValue(title, uri)
  }
  return part.dateElement?.dateElementProperties.displayText ?? ''
}

const styledElement = (part: ParagraphElement) =>
  part.textRun ?? part.person ?? part.richLink ?? part.dateElement

/** The parts' text joined, crossed-out stretches in `~~`: writers strike a value that no longer holds. */
export function joinMarkingStruck(parts: readonly ParagraphElement[], shown: string[]): string {
  const stretches: { struck: boolean; text: string }[] = []
  for (const [index, part] of parts.entries()) {
    if (!shown[index]) {
      continue
    }
    const struck = styledElement(part)?.textStyle?.strikethrough === true
    const last = stretches.at(-1)
    if (last?.struck === struck) {
      last.text += shown[index]
    } else {
      stretches.push({ struck, text: shown[index] ?? '' })
    }
  }
  return stretches
    .map(({ struck, text }) => (struck ? text.replace(/\S(?:.*\S)?/s, '~~$&~~') : text))
    .join('')
}

export function renderParagraphElement(part: ParagraphElement, suggestions: Set<string>): string {
  const element = styledElement(part)
  if (!element) {
    return ''
  }
  const content = elementText(part)
  for (const id of [
    ...(element.suggestedInsertionIds ?? []),
    ...(element.suggestedDeletionIds ?? [])
  ]) {
    suggestions.add(id)
  }
  return element.suggestedDeletionIds?.length
    ? `[-${content}-]`
    : element.suggestedInsertionIds?.length
      ? `[+${content}+]`
      : content
}
