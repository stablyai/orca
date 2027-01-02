import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  isAgentSessionQuestionAnswered,
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionQuestionAnswers
} from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  readAgentSessionPromptAnswerProblem,
  withPromptAnswerProblem,
  type AgentSessionPromptAnswerProblem
} from '#shared/agent-session/failures/agent-session-prompt-answer-problem'
import type {
  AgentJournalFreeTextInput,
  AgentJournalQuestion
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS,
  MAX_JOURNAL_PROMPT_OPTIONS
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'
import { pendingAcpResolution, type AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import { AcpRpcError } from '../transport/acp-errors'
import {
  OTHER_CHOICE,
  choiceList,
  fieldChoices,
  listedChoiceCount,
  propertySchema,
  unsupportedForm,
  type Choice,
  type Property
} from './acp-form-field-choices'

export const ACP_FORM_ELICITATION_METHOD = 'elicitation/create'
const OTHER_SUFFIXES = ['__other', '_custom', '_other'] as const
const NOT_SHOWN_ANSWER = `Not shown to the user: Orca shows at most ${MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS} questions at once. Ask again.`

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

const emptyFormSchema = lazyZodSchema(() =>
  z.object({
    mode: z.literal('form'),
    message: z.string(),
    requestedSchema: z.looseObject({
      type: z.literal('object').optional(),
      properties: z.strictObject({}).optional(),
      required: z.array(z.never()).nullish()
    })
  })
)

type Field = {
  key: string
  otherKey?: string
  choices?: Choice[]
  writeIn: boolean
  question: AgentJournalQuestion
}

// An agent can ask again only if the hidden field accepts the note as text.
function acceptsNotShownAnswer(property: Property | undefined): boolean {
  return (
    property?.type === 'string' &&
    !property.enum &&
    !property.oneOf &&
    property.format === undefined &&
    property.pattern === undefined &&
    property.const === undefined &&
    (property.minLength ?? 0) <= NOT_SHOWN_ANSWER.length &&
    (typeof property.maxLength !== 'number' || property.maxLength >= NOT_SHOWN_ANSWER.length)
  )
}

function isNumberField(property: Property): boolean {
  return property.type === 'number' || property.type === 'integer'
}

const isoDate = lazyZodSchema(() => z.iso.date())
const isoDateTime = lazyZodSchema(() => z.iso.datetime({ offset: true }))

function dateFieldFormat({ type, format }: Property): 'date' | 'date-time' | undefined {
  if (type !== 'string') {
    return undefined
  }
  return format === 'date' || format === 'date-time' ? format : undefined
}

function dateFieldSchema(format: 'date' | 'date-time'): z.ZodType<string> {
  return format === 'date' ? isoDate : isoDateTime
}

function fieldLabel(key: string, property: Property): string {
  return property.title?.trim() || key
}

// Number() also accepts hexadecimal, binary and octal literals. Only decimal answers belong here.
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

// Conversion can round a fractional answer to an integer, including underflow to zero.
function hasFractionalDigits(text: string): boolean {
  const [coefficient = '', exponent = '0'] = text.split(/e/i)
  const places = (coefficient.split('.')[1]?.length ?? 0) - Number(exponent)
  return places > 0 && /[1-9]/.test(coefficient.replace('.', '').slice(-places))
}

function parseNumberField(property: Property, input: string): number | undefined {
  const text = input.trim()
  if (!DECIMAL.test(text)) {
    return undefined
  }
  const value = Number(text)
  if (
    (property.type === 'integer' ? !Number.isSafeInteger(value) : !Number.isFinite(value)) ||
    ((property.type === 'integer' || value === 0) && hasFractionalDigits(text)) ||
    (typeof property.minimum === 'number' && value < property.minimum) ||
    (typeof property.maximum === 'number' && value > property.maximum)
  ) {
    return undefined
  }
  return value
}

// Null means no value can be entered. An optional field can still be skipped.
function numberRange({
  type,
  minimum,
  maximum
}: Property): AgentJournalFreeTextInput['numberRange'] | null {
  const integer = type === 'integer'
  const limit = integer ? Number.MAX_SAFE_INTEGER : Number.MAX_VALUE
  const low = Math.max(typeof minimum === 'number' ? minimum : -limit, -limit)
  const high = Math.min(typeof maximum === 'number' ? maximum : limit, limit)
  const min = integer ? Math.ceil(low) : low
  const max = integer ? Math.floor(high) : high
  if (!(min <= max)) {
    return null
  }
  if (typeof minimum !== 'number' && typeof maximum !== 'number') {
    return undefined
  }
  return {
    integer,
    ...(typeof minimum === 'number' ? { minimum: min } : {}),
    ...(typeof maximum === 'number' ? { maximum: max } : {})
  }
}

function invalidFieldAnswer(
  property: Property,
  problem: AgentSessionPromptAnswerProblem
): AcpRpcError {
  const normalized = readAgentSessionPromptAnswerProblem(problem)
  const label = normalized ? ` for "${normalized.field}"` : ''
  const message =
    problem.kind === 'invalidDate'
      ? `Expected a valid date (YYYY-MM-DD)${label}`
      : problem.kind === 'invalidDateTime'
        ? `Expected a valid date-time with a time-zone offset (YYYY-MM-DDTHH:MM:SSZ)${label}`
        : `Expected a valid ${property.type} within the requested bounds${label}`
  const error = new AcpRpcError(-32602, message)
  return normalized ? withPromptAnswerProblem(error, normalized) : error
}

function withinLimits<T extends string | string[]>(
  property: Property,
  answer: T,
  field: string
): T {
  const list = property.type === 'array'
  const min = (list ? property.minItems : property.minLength) ?? 0
  const max = (list ? property.maxItems : property.maxLength) ?? Infinity
  // Form schemas count characters rather than UTF-16 units.
  const count = Array.from<string>(answer).length
  if (count < min || count > max) {
    throw invalidFieldAnswer(property, { kind: 'invalidValue', field })
  }
  return answer
}

function textFieldValue(property: Property, text: string, field: string): number | string {
  if (!isNumberField(property)) {
    const format = dateFieldFormat(property)
    if (format && dateFieldSchema(format).safeParse(text).success === false) {
      throw invalidFieldAnswer(property, {
        kind: format === 'date' ? 'invalidDate' : 'invalidDateTime',
        field
      })
    }
    return withinLimits(property, text, field)
  }
  const value = parseNumberField(property, text)
  if (value === undefined) {
    throw invalidFieldAnswer(property, { kind: 'invalidValue', field })
  }
  return value
}

// A boolean default names its Yes/No choice and an array default every choice it lists.
function defaultChoiceValues(property: Property): Set<unknown> {
  return new Set(
    [property.default].flat().map((value) => (typeof value === 'boolean' ? String(value) : value))
  )
}

function defaultText(property: Property): { multiline?: true; initialValue?: string } {
  const value = property.default
  if (isNumberField(property) && (typeof value === 'number' || typeof value === 'string')) {
    const initialValue = String(value)
    return parseNumberField(property, initialValue) === undefined ? {} : { initialValue }
  }
  return typeof value === 'string' ? { multiline: true, initialValue: value } : {}
}

/** The card shows a few fields. An MCP server reads the answer as data, so a form with a field
 *  the card cut off can't be answered: a required one would go incomplete, and an optional text
 *  one would carry the "ask again" note the person never wrote. */
export function acpFormShowsEveryField(
  params: unknown,
  presentation: AcpRequestPresentation
): boolean {
  if (emptyFormSchema.safeParse(params).success) {
    return presentation.body.kind === 'approval'
  }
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

/** A form with no fields only asks the person to say yes or no. */
function confirmPresentation(message: string): AcpRequestPresentation {
  return {
    body: {
      kind: 'approval',
      title: 'Approve this action?',
      ...(message.trim() ? { description: message } : {}),
      personOnly: true,
      detail: null,
      options: [
        { id: 'accept', label: 'Allow', intent: 'allow_once' },
        { id: 'decline', label: 'Deny', intent: 'reject_once' }
      ],
      resolution: pendingAcpResolution
    },
    reply: (response) => {
      if (response === null) {
        return { action: 'cancel' }
      }
      if (response.kind === 'option' && response.optionId === 'accept') {
        return { action: 'accept', content: {} }
      }
      if (response.kind === 'option' && response.optionId === 'decline') {
        return { action: 'decline' }
      }
      throw new AcpRpcError(-32602, 'Permission answer must select an offered option')
    }
  }
}

/** Keeps form field identity while presenting choices and text on the existing question card.
 *  With `writeIns`, a choice field without a text companion also takes typed text as its value
 *  (added to an array's). */
export function acpFormElicitationPresentation(
  params: unknown,
  { writeIns = false }: { writeIns?: boolean } = {}
): AcpRequestPresentation {
  const empty = emptyFormSchema.safeParse(params)
  if (empty.success) {
    return confirmPresentation(empty.data.message)
  }
  const parsed = formSchema.safeParse(params)
  if (!parsed.success) {
    throw unsupportedForm()
  }
  const { message, requestedSchema } = parsed.data
  const properties = requestedSchema.properties
  const required = new Set(requestedSchema.required)
  const { keys, otherKeys, otherChoiceKeys } = pairFormFields(properties, required)
  const shown = keys.slice(0, MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS)
  const noteKey = (key: string): string | undefined => {
    const field = otherKeys.get(key) ?? key
    return acceptsNotShownAnswer(properties[field]) ? field : undefined
  }
  if (
    shown.length === 0 ||
    requestedSchema.required?.some((key) => !shown.includes(key) && noteKey(key) === undefined)
  ) {
    throw unsupportedForm()
  }
  const fields: Field[] = shown.map((key, index) => {
    const property = properties[key]!
    const otherKey = otherKeys.get(key)
    // A choice the card cuts off can't be picked, or typed without a text box.
    if (!writeIns && !otherKey && listedChoiceCount(property) > MAX_JOURNAL_PROMPT_OPTIONS) {
      throw unsupportedForm()
    }
    const choices = fieldChoices(property, otherKey !== undefined, otherChoiceKeys.has(key))
    const range = !choices && isNumberField(property) ? numberRange(property) : undefined
    if (required.has(key) && range === null) {
      throw unsupportedForm()
    }
    // A text companion already carries typed text, which the choice field's schema would reject.
    const writeIn = writeIns && !otherKey && property.type !== 'boolean'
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
              ...(isNumberField(property) ||
              (required.has(key) &&
                ((property.minLength ?? 0) >= 1 || dateFieldFormat(property) !== undefined))
                ? {}
                : { allowEmpty: true }),
              ...defaultText(property),
              ...(range ? { numberRange: range } : {}),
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
          const raw = answer.other ?? ''
          const property = properties[key]!
          const isDate = dateFieldFormat(property) !== undefined
          const text = isDate ? raw.trim() : raw
          // A blank optional field is left out when its minimum or date format rules out an empty answer.
          if (text || !question.skippable || !(property.minLength || isDate)) {
            content[key] = textFieldValue(property, text, fieldLabel(key, property))
          }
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
          // Companion text alone answers an optional list, which is left out when it can't be empty.
          if (values.length > 0 || !properties[key]!.minItems) {
            content[key] = withinLimits(properties[key]!, values, fieldLabel(key, properties[key]!))
          }
        } else if (values[0] !== undefined) {
          content[key] = properties[key]!.type === 'boolean' ? values[0] === 'true' : values[0]
        }
        if (otherKey && answer.other?.trim()) {
          const otherProperty = properties[otherKey]!
          const otherLabel = otherProperty.title?.trim() || fieldLabel(key, properties[key]!)
          content[otherKey] = textFieldValue(otherProperty, answer.other, otherLabel)
        }
      }
      for (const key of keys.slice(MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS)) {
        const field = noteKey(key)
        if (field === undefined) {
          continue
        }
        content[field] = NOT_SHOWN_ANSWER
        if (otherChoiceKeys.has(key)) {
          content[key] = properties[key]!.type === 'array' ? [OTHER_CHOICE] : OTHER_CHOICE
        }
      }
      return { action: 'accept', content }
    }
  }
}
