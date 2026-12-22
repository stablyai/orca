import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const ParagraphElementSchema = lazyZodSchema(() => {
  const suggestions = {
    suggestedInsertionIds: z.array(z.string()).optional(),
    suggestedDeletionIds: z.array(z.string()).optional()
  }
  return z.object({
    startIndex: z.number().optional(),
    textRun: z
      .object({
        content: z.string().optional(),
        textStyle: z
          .object({
            link: z.object({ url: z.string().optional() }).optional()
          })
          .optional()
          .catch(undefined),
        ...suggestions
      })
      .optional(),
    person: z
      .object({
        personProperties: z.object({ name: z.string().optional(), email: z.string() }),
        ...suggestions
      })
      .optional()
      .catch(undefined),
    richLink: z
      .object({
        richLinkProperties: z.object({ title: z.string(), uri: z.string() }),
        ...suggestions
      })
      .optional()
      .catch(undefined),
    dateElement: z
      .object({
        dateElementProperties: z.object({ displayText: z.string().optional() }),
        ...suggestions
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

function renderParagraphElement(part: ParagraphElement, suggestions: Set<string>): string {
  const element = part.textRun ?? part.person ?? part.richLink ?? part.dateElement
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

/** A link can span several text runs when only part of its label is bold or italic. */
export function renderParagraphElements(
  parts: ParagraphElement[],
  suggestions: Set<string>
): string {
  const text: string[] = []
  let label = ''
  for (const [index, part] of parts.entries()) {
    const content = renderParagraphElement(part, suggestions)
    const url = part.textRun?.textStyle?.link?.url
    if (!url) {
      text.push(content)
      continue
    }
    label += content
    if (parts[index + 1]?.textRun?.textStyle?.link?.url !== url) {
      text.push(label ? labeledValue(label, url) : '')
      label = ''
    }
  }
  return text.join('')
}
