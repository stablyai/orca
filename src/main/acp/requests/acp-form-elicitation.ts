import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  isAgentSessionQuestionAnswered,
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionQuestionAnswers
} from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { AgentJournalQuestion } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS,
  MAX_JOURNAL_PROMPT_OPTIONS
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'
import { pendingAcpResolution, type AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import { AcpRpcError } from '../transport/acp-errors'

export const ACP_FORM_ELICITATION_METHOD = 'elicitation/create'
const OTHER_SUFFIXES = ['__other', '_custom', '_other'] as const
// A choice field listing this value takes its text from `<key>_other` (Droid's AskUser).
const OTHER_CHOICE = 'other'
const NOT_SHOWN_ANSWER = `Not shown to the user: Orca shows at most ${MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS} questions at once. Ask again.`

const choiceSchema = lazyZodSchema(() =>
  z.looseObject({
    const: z.string(),
    title: z.string().optional(),
    description: z.string().optional()
  })
)
const propertySchema = lazyZodSchema(() =>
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
const formSchema = lazyZodSchema(() =>
  z.object({
    mode: z.literal('form'),
    message: z.string(),
    requestedSchema: z.looseObject({
      properties: z.record(z.string(), propertySchema),
      required: z.array(z.string()).optional()
    })
  })
)

type Choice = { value: string; label: string; description?: string }
type Property = z.infer<typeof propertySchema>
type Field = {
  key: string
  otherKey?: string
  choices?: Choice[]
  writeIn: boolean
  question: AgentJournalQuestion
}

const unsupportedForm = () => new AcpRpcError(-32602, 'Unsupported ACP elicitation form')

// A form field with no choices becomes a text answer; enums and arrays become pickable options.
function fieldChoices(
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
  const values = property.type === 'array' ? property.items?.enum : property.enum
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

function isNumberField(property: Property): boolean {
  return property.type === 'number' || property.type === 'integer'
}

function fitsNumberField(property: Property, value: number): boolean {
  return property.type === 'integer' ? Number.isInteger(value) : Number.isFinite(value)
}

// A number field sends its text as a number when it reads as one, otherwise as typed.
function textFieldValue(property: Property, text: string): number | string {
  if (!isNumberField(property)) {
    return text
  }
  const value = Number(text)
  return fitsNumberField(property, value) ? value : text
}

// A boolean default names its Yes/No choice and an array default every choice it lists.
function defaultChoiceValues(property: Property): Set<unknown> {
  return new Set(
    [property.default].flat().map((value) => (typeof value === 'boolean' ? String(value) : value))
  )
}

function defaultText(property: Property): { multiline?: true; initialValue?: string } {
  const value = property.default
  if (typeof value === 'string') {
    return { multiline: true, initialValue: value }
  }
  return isNumberField(property) && typeof value === 'number' && fitsNumberField(property, value)
    ? { initialValue: String(value) }
    : {}
}

function choiceList(p: Property): z.infer<typeof choiceSchema>[] | undefined {
  return p.type === 'boolean' ? undefined : p.type === 'array' ? p.items?.anyOf : p.oneOf
}

/** The card shows a few fields. An MCP server reads the answer as data, so a form with a field
 *  the card cut off can't be answered: a required one would go incomplete, and an optional text
 *  one would carry the "ask again" note the person never wrote. */
export function acpFormShowsEveryField(
  params: unknown,
  presentation: AcpRequestPresentation
): boolean {
  const parsed = formSchema.safeParse(params)
  if (!parsed.success || presentation.body.kind !== 'question') {
    return false
  }
  const { properties, required } = parsed.data.requestedSchema
  if (required?.some((key) => !Object.hasOwn(properties, key))) {
    return false
  }
  const questions = presentation.body.questions ?? []
  const fits = questions.every((q) => q.options.length <= MAX_JOURNAL_PROMPT_OPTIONS)
  return fits && questions.length === pairFormFields(properties, new Set(required)).keys.length
}

/** Each field that gets its own question (`keys`), and the "other" text box that rides on a choice
 *  field's question instead (`otherKeys`; `otherChoiceKeys` when the choice lists "other"). */
function pairFormFields(
  properties: Record<string, Property>,
  required: ReadonlySet<string>
): { keys: string[]; otherKeys: Map<string, string>; otherChoiceKeys: Set<string> } {
  const isTextCompanion = (candidate: string): boolean => {
    const other = properties[candidate]
    return (
      other?.type === 'string' &&
      !other.enum &&
      !other.oneOf &&
      other.format === undefined &&
      !required.has(candidate)
    )
  }
  const otherKeys = new Map<string, string>()
  const otherChoiceKeys = new Set<string>()
  for (const [key, property] of Object.entries(properties)) {
    // Pairs even a required field: its text box stands in for the listed "other" choice.
    if (
      choiceList(property)?.some((choice) => choice.const === OTHER_CHOICE) &&
      isTextCompanion(`${key}_other`)
    ) {
      otherKeys.set(key, `${key}_other`)
      otherChoiceKeys.add(key)
      continue
    }
    if (
      required.has(key) ||
      (property.type !== 'string' && property.type !== 'array') ||
      !(property.enum || property.oneOf || property.type === 'array')
    ) {
      continue
    }
    const otherKey = OTHER_SUFFIXES.map((suffix) => key + suffix).find(isTextCompanion)
    if (otherKey) {
      otherKeys.set(key, otherKey)
    }
  }
  const companions = new Set(otherKeys.values())
  const keys = Object.keys(properties).filter((key) => !companions.has(key))
  return { keys, otherKeys, otherChoiceKeys }
}

/** Keeps form field identity while presenting choices and text on the existing question card.
 *  With `writeIns`, a choice field without a text companion also takes typed text as its value
 *  (added to an array's). */
export function acpFormElicitationPresentation(
  params: unknown,
  { writeIns = false }: { writeIns?: boolean } = {}
): AcpRequestPresentation {
  const parsed = formSchema.safeParse(params)
  if (!parsed.success) {
    throw unsupportedForm()
  }
  const { message, requestedSchema } = parsed.data
  const properties = requestedSchema.properties
  const required = new Set(requestedSchema.required)
  const { keys, otherKeys, otherChoiceKeys } = pairFormFields(properties, required)
  if (keys.length === 0) {
    throw unsupportedForm()
  }
  // A text companion already carries typed text, which the choice field's schema would reject.
  const hasWriteIn = (key: string): boolean =>
    writeIns && !otherKeys.has(key) && properties[key]!.type !== 'boolean'
  // The card lists only the first MAX_JOURNAL_PROMPT_OPTIONS choices. With no box to type a value
  // in, a choice past them could never be picked, so the form is not one the card can show.
  // Every field is checked, including ones past the questions shown, so field order cannot hide one.
  for (const key of keys) {
    const choices = fieldChoices(properties[key]!, otherKeys.has(key), otherChoiceKeys.has(key))
    if (
      choices &&
      choices.length > MAX_JOURNAL_PROMPT_OPTIONS &&
      !otherKeys.has(key) &&
      !hasWriteIn(key)
    ) {
      throw unsupportedForm()
    }
  }
  const fields: Field[] = keys.slice(0, MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS).map((key, index) => {
    const property = properties[key]!
    const otherKey = otherKeys.get(key)
    const choices = fieldChoices(property, otherKey !== undefined, otherChoiceKeys.has(key))
    const writeIn = hasWriteIn(key)
    const id = `q${index + 1}`
    const defaults = defaultChoiceValues(property)
    const ownText = [property.title, property.description].filter(Boolean)
    // The form message is shared context, so it opens only the first card (or stands in for a bare field).
    const shared = message && (index === 0 || ownText.length === 0) ? [message] : []
    const question: AgentJournalQuestion = {
      id,
      question: [...new Set([...shared, ...ownText])].join('\n\n'),
      ...(property.title ? { header: property.title } : {}),
      multiSelect: property.type === 'array',
      options: (choices ?? []).map((choice, choiceIndex) => ({
        id: `o${choiceIndex + 1}`,
        label: defaults.has(choice.value) ? `${choice.label} (Recommended)` : choice.label,
        ...(choice.description ? { description: choice.description } : {})
      })),
      ...(!choices || otherKey || writeIn ? { freeTextQuestionId: id } : {}),
      // The form's schema lets an optional field be left out; a required one must be answered.
      ...(required.has(key) ? {} : { skippable: true as const }),
      ...(!choices
        ? {
            freeTextInput: {
              ...(isNumberField(property) || (required.has(key) && (property.minLength ?? 0) >= 1)
                ? {}
                : { allowEmpty: true }),
              ...defaultText(property),
              ...(property.description ? { placeholder: property.description } : {}),
              ...(isNumberField(property) || property.format !== undefined
                ? { typedValue: true as const }
                : {})
            }
          }
        : {})
    }
    return { key, otherKey, choices, writeIn, question }
  })
  const questions = fields.map((field) => field.question)
  // Clients without `questions` read the top-level fields, which can carry only one single-choice question.
  const first = questions.length === 1 && !questions[0]!.multiSelect ? questions[0]! : undefined
  const body = {
    kind: 'question' as const,
    question: first?.question ?? (message || questions[0]!.question),
    options: first?.options ?? [],
    ...(first?.freeTextQuestionId ? { freeTextQuestionId: first.freeTextQuestionId } : {}),
    ...(first?.freeTextInput ? { freeTextInput: first.freeTextInput } : {}),
    questions,
    resolution: pendingAcpResolution
  }
  return {
    body,
    reply: (response) => {
      if (response === null) {
        return { action: 'cancel' }
      }
      const answers =
        response.kind === 'answers'
          ? response.answers
          : legacyAgentSessionQuestionAnswers(body, response.optionId)
      if (!answers || !isValidAgentSessionQuestionAnswers(questions, answers)) {
        throw new AcpRpcError(-32602, 'Question answer does not match the offered questions')
      }
      const content: Record<string, string | number | boolean | string[]> = {}
      for (const { key, otherKey, choices, writeIn, question } of fields) {
        const answer = answers.find((entry) => entry.questionId === question.id)!
        // Validation admits a skip only for an optional field, which the form content leaves out.
        if (!isAgentSessionQuestionAnswered(question, answer)) {
          continue
        }
        if (!choices) {
          content[key] = textFieldValue(properties[key]!, answer.other ?? '')
          continue
        }
        const values = answer.optionIds.map(
          (id) => choices[question.options.findIndex((option) => option.id === id)]!.value
        )
        if (otherChoiceKeys.has(key) && answer.other?.trim()) {
          values.push(OTHER_CHOICE)
        }
        if (writeIn && answer.other?.trim()) {
          values.push(answer.other)
        }
        if (question.multiSelect) {
          content[key] = values
        } else if (values[0] !== undefined) {
          content[key] = properties[key]!.type === 'boolean' ? values[0] === 'true' : values[0]
        }
        if (otherKey && answer.other?.trim()) {
          content[otherKey] = answer.other
        }
      }
      for (const key of keys.slice(MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS)) {
        const otherKey = otherKeys.get(key)
        if (otherKey) {
          content[otherKey] = NOT_SHOWN_ANSWER
          if (otherChoiceKeys.has(key)) {
            content[key] = properties[key]!.type === 'array' ? [OTHER_CHOICE] : OTHER_CHOICE
          }
        } else if (
          properties[key]!.type === 'string' &&
          !properties[key]!.enum &&
          !properties[key]!.oneOf
        ) {
          content[key] = NOT_SHOWN_ANSWER
        }
      }
      return { action: 'accept', content }
    }
  }
}
