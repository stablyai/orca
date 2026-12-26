import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { AcpRpcError } from '../transport/acp-errors'

// A choice field listing this value takes its text from `<key>_other` (Droid's AskUser).
export const OTHER_CHOICE = 'other'

const choiceSchema = lazyZodSchema(() =>
  z.looseObject({
    const: z.string(),
    title: z.string().optional(),
    description: z.string().optional()
  })
)

export const propertySchema = lazyZodSchema(() =>
  z.looseObject({
    type: z.enum(['string', 'boolean', 'array', 'number', 'integer']),
    title: z.string().optional(),
    description: z.string().optional(),
    format: z.string().optional(),
    default: z.unknown().optional(),
    minLength: z.number().optional(),
    enum: z.array(z.string()).optional(),
    oneOf: z.array(choiceSchema).optional(),
    items: z
      .looseObject({
        enum: z.array(z.string()).optional(),
        anyOf: z.array(choiceSchema).optional()
      })
      .optional()
  })
)

export type Choice = { value: string; label: string; description?: string }
export type Property = z.infer<typeof propertySchema>

export const unsupportedForm = () => new AcpRpcError(-32602, 'Unsupported ACP elicitation form')

// A form field with no choices becomes a text answer; enums and arrays become pickable options.
export function fieldChoices(
  property: Property,
  hasOther: boolean,
  otherChoice: boolean
): Choice[] | undefined {
  if (property.type === 'boolean') {
    return [
      { value: 'true', label: 'Yes' },
      { value: 'false', label: 'No' }
    ]
  }
  const listed = choiceList(property)
  const oneOf = otherChoice ? listed?.filter((choice) => choice.const !== OTHER_CHOICE) : listed
  const values = enumValues(property)
  const choices =
    oneOf?.map((choice) => ({
      value: choice.const,
      label: choice.title || choice.const,
      ...(choice.description ? { description: choice.description } : {})
    })) ?? values?.map((value) => ({ value, label: value }))
  if ((choices?.length === 0 && !hasOther) || (property.type === 'array' && !choices)) {
    throw unsupportedForm()
  }
  return choices
}

export function choiceList(p: Property): z.infer<typeof choiceSchema>[] | undefined {
  return p.type === 'boolean' ? undefined : p.type === 'array' ? p.items?.anyOf : p.oneOf
}

function enumValues(p: Property): string[] | undefined {
  return p.type === 'boolean' ? undefined : p.type === 'array' ? p.items?.enum : p.enum
}

export function listedChoiceCount(p: Property): number {
  return (choiceList(p) ?? enumValues(p))?.length ?? 0
}

/** The text a choice field's "other" box sends. Droid's AskUser reads `<key>_other` only when the
 *  choice is "other", so a single pick with a note (its values end in "other") goes as "other",
 *  the picked choice's label leading the trimmed note. */
export function otherText(
  question: { multiSelect: boolean },
  choices: { value: string; label: string }[],
  values: string[],
  key: string,
  otherKey: string,
  note: string
): Record<string, string> {
  if (question.multiSelect || values.length < 2) {
    return { [otherKey]: note }
  }
  const label = choices.find((choice) => choice.value === values[0])!.label
  return { [key]: OTHER_CHOICE, [otherKey]: `${label}, ${note.trim()}` }
}
