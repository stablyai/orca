import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const ParagraphElementSchema = lazyZodSchema(() => {
  const suggestions = {
    suggestedInsertionIds: z.array(z.string()).optional(),
    suggestedDeletionIds: z.array(z.string()).optional()
  }
  return z.object({
    startIndex: z.number().optional(),
    textRun: z.object({ content: z.string().optional(), ...suggestions }).optional(),
    footnoteReference: z
      .object({
        footnoteId: z.string().optional(),
        footnoteNumber: z.string().optional(),
        ...suggestions
      })
      .optional(),
    inlineObjectElement: z
      .object({ inlineObjectId: z.string().optional(), ...suggestions })
      .optional()
      .catch(undefined),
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

export const EmbeddedObjectSchema = lazyZodSchema(() =>
  z.object({
    embeddedObject: z
      .object({ title: z.string().optional(), description: z.string().optional() })
      .optional()
      .catch(undefined)
  })
)

/** Says a picture, drawing or chart is there, by its alt text when it has one. */
export function pictureLabel(properties: z.infer<typeof EmbeddedObjectSchema> | undefined): string {
  const { title, description } = properties?.embeddedObject ?? {}
  const alt = (description?.trim() || title || '').replace(/[\s[\]]+/g, ' ').trim()
  return alt ? `[image: ${alt}]` : '[image]'
}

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

export function renderParagraphElement(part: ParagraphElement, suggestions: Set<string>): string {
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
