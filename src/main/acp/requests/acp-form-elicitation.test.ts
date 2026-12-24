import { describe, expect, it } from 'vitest'
import { acpFormElicitationPresentation } from './acp-form-elicitation'
import {
  agentSessionProviderQuestionAnswers,
  isValidAgentSessionQuestionAnswers
} from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'

const options = [
  { const: 'option_0', title: 'Blue' },
  { const: 'option_1', title: 'Green' }
]
const otherOption = { const: 'other', title: 'Other answer' }

// Droid 1.17.2 AskUser: every question is required, lists an "other" choice and has a text companion.
function droidForm() {
  const choices = [...options, otherOption]
  const properties: Record<string, unknown> = {}
  for (const index of [1, 2, 3, 4]) {
    properties[`question_${index}`] =
      index === 2
        ? { type: 'array', title: `Topic ${index}`, items: { anyOf: choices }, minItems: 1 }
        : { type: 'string', title: `Topic ${index}`, oneOf: choices }
    properties[`question_${index}_other`] = {
      type: 'string',
      title: `Topic ${index}: Other answer`,
      description: 'Enter your answer here if you select Other answer.'
    }
  }
  return {
    mode: 'form',
    message: 'Droid needs your answers to continue.',
    requestedSchema: {
      type: 'object',
      properties,
      required: ['question_1', 'question_2', 'question_3', 'question_4']
    }
  }
}

describe('acpFormElicitationPresentation', () => {
  it('shows each Droid question on one card and writes typed text as its "other" choice', () => {
    const presentation = acpFormElicitationPresentation(droidForm())
    const questions =
      presentation.body.kind === 'question' ? (presentation.body.questions ?? []) : []
    expect(questions.map((question) => question.header)).toEqual([
      'Topic 1',
      'Topic 2',
      'Topic 3',
      'Topic 4'
    ])
    for (const question of questions) {
      expect(question.options.map((option) => option.label)).toEqual(['Blue', 'Green'])
      expect(question.freeTextQuestionId).toBe(question.id)
    }
    expect(
      presentation.reply({
        kind: 'answers',
        answers: [
          { questionId: 'q1', optionIds: ['o1'] },
          { questionId: 'q2', optionIds: ['o2'], other: 'Teal' },
          { questionId: 'q3', optionIds: [], other: 'Navy' },
          { questionId: 'q4', optionIds: ['o2'] }
        ]
      })
    ).toEqual({
      action: 'accept',
      content: {
        question_1: 'option_0',
        question_2: ['option_1', 'other'],
        question_2_other: 'Teal',
        question_3: 'other',
        question_3_other: 'Navy',
        question_4: 'option_1'
      }
    })
  })

  it('sends write-in text only to the companion field when a choice field has one', () => {
    // Copilot write-ins meet a forwarded MCP form that pairs its choice fields with text companions.
    const presentation = acpFormElicitationPresentation(
      {
        mode: 'form',
        message: 'Configure the deploy',
        requestedSchema: {
          properties: {
            region: { type: 'string', title: 'Region', enum: ['us', 'eu'] },
            region_other: { type: 'string', title: 'Other region' },
            colors: { type: 'array', title: 'Colors', items: { anyOf: [...options, otherOption] } },
            colors_other: { type: 'string', title: 'Other color' }
          },
          required: ['colors']
        }
      },
      { writeIns: true }
    )
    expect(
      presentation.reply({
        kind: 'answers',
        answers: [
          { questionId: 'q1', optionIds: [], other: 'ap-southeast' },
          { questionId: 'q2', optionIds: ['o2'], other: 'Teal' }
        ]
      })
    ).toEqual({
      action: 'accept',
      content: {
        region_other: 'ap-southeast',
        colors: ['option_1', 'other'],
        colors_other: 'Teal'
      }
    })
  })
})

function form(required: string[]) {
  return acpFormElicitationPresentation({
    mode: 'form',
    message: 'Configure the deploy',
    requestedSchema: {
      properties: {
        region: { type: 'string', title: 'Region', enum: ['us', 'eu'] },
        features: { type: 'array', title: 'Features', items: { enum: ['auth', 'billing'] } }
      },
      required
    }
  })
}

describe('ACP form elicitation replies', () => {
  it('lets only optional fields be skipped', () => {
    const { body } = form(['features'])
    expect(body.kind === 'question' && body.questions?.map((q) => q.skippable)).toEqual([
      true,
      undefined
    ])
  })

  it('leaves a skipped optional field out of the form content', () => {
    expect(
      form([]).reply({
        kind: 'answers',
        answers: [
          { questionId: 'q1', optionIds: ['o2'] },
          { questionId: 'q2', optionIds: [] }
        ]
      })
    ).toEqual({ action: 'accept', content: { region: 'eu' } })
  })

  it('refuses a reply that skips a required field', () => {
    expect(() =>
      form(['features']).reply({
        kind: 'answers',
        answers: [
          { questionId: 'q1', optionIds: ['o2'] },
          { questionId: 'q2', optionIds: [] }
        ]
      })
    ).toThrow(/does not match/)
  })
})

function numberForm() {
  return acpFormElicitationPresentation({
    mode: 'form',
    message: 'Size the cluster',
    requestedSchema: {
      properties: {
        replicas: { type: 'integer', title: 'Replicas' },
        cpu: { type: 'number', title: 'CPU cores' }
      },
      required: ['replicas']
    }
  })
}

function answerNumbers(replicas: string, cpu: string) {
  return numberForm().reply({
    kind: 'answers',
    answers: [
      { questionId: 'q1', optionIds: [], other: replicas },
      { questionId: 'q2', optionIds: [], other: cpu }
    ]
  })
}

describe('ACP form number fields', () => {
  it('asks for a number field as typed text', () => {
    const { body } = numberForm()
    const questions = body.kind === 'question' ? (body.questions ?? []) : []
    expect(questions.map((question) => question.header)).toEqual(['Replicas', 'CPU cores'])
    for (const question of questions) {
      expect(question.options).toEqual([])
      expect(question.freeTextQuestionId).toBe(question.id)
    }
  })

  it('sends typed text that reads as the field type as a number', () => {
    expect(answerNumbers('3', ' 2.5 ')).toEqual({
      action: 'accept',
      content: { replicas: 3, cpu: 2.5 }
    })
  })

  it('sends typed text that does not read as the field type as written', () => {
    expect(answerNumbers('2.5', 'about four')).toEqual({
      action: 'accept',
      content: { replicas: '2.5', cpu: 'about four' }
    })
  })

  it('refuses an empty answer to a required number field', () => {
    expect(() => answerNumbers('', '1')).toThrow(/does not match/)
  })
})

describe('ACP form answers with files', () => {
  // OMP's ask: a single choice with a typed "other" companion.
  const ompForm = {
    mode: 'form',
    message: 'Pick one',
    requestedSchema: {
      type: 'object',
      properties: {
        q0: { type: 'string', title: 'Color', oneOf: options, default: 'option_0' },
        q0__other: { type: 'string', title: 'Other' }
      }
    }
  }

  it('sends a picked choice and each file path as typed text, and refuses files where none goes', () => {
    const presentation = acpFormElicitationPresentation(ompForm)
    const questions =
      presentation.body.kind === 'question' ? (presentation.body.questions ?? []) : []
    const answers = [
      { questionId: 'q1', optionIds: ['o2'], attachments: ['/host/shot.png', '/host/log.txt'] }
    ]
    expect(isValidAgentSessionQuestionAnswers(questions, answers)).toBe(true)
    expect(
      presentation.reply({
        kind: 'answers',
        answers: agentSessionProviderQuestionAnswers(questions, answers)
      })
    ).toEqual({
      action: 'accept',
      content: {
        q0__other: 'Green\n\nAttached image: "/host/shot.png"\nAttached file: "/host/log.txt"'
      }
    })
    const choiceOnly = questions.map((question) => ({ ...question, freeTextQuestionId: undefined }))
    expect(isValidAgentSessionQuestionAnswers(choiceOnly, answers)).toBe(false)
    // A number field's text is checked against its type, so a file line can't join it.
    const numberForm = acpFormElicitationPresentation({
      mode: 'form',
      message: 'How many?',
      requestedSchema: { type: 'object', properties: { count: { type: 'integer' } } }
    })
    const numberQuestions =
      numberForm.body.kind === 'question' ? (numberForm.body.questions ?? []) : []
    expect(
      isValidAgentSessionQuestionAnswers(numberQuestions, [
        { questionId: 'q1', optionIds: [], other: '3', attachments: ['/host/log.txt'] }
      ])
    ).toBe(false)
  })
})

function defaultQuestions(properties: Record<string, unknown>) {
  const { body } = acpFormElicitationPresentation({
    mode: 'form',
    message: 'Configure',
    requestedSchema: { properties }
  })
  return body.kind === 'question' ? (body.questions ?? []) : []
}

describe('ACP form defaults', () => {
  it('marks every choice a boolean or array default names, and ignores one not offered', () => {
    const questions = defaultQuestions({
      notify: { type: 'boolean', title: 'Notify', default: false },
      colors: {
        type: 'array',
        title: 'Colors',
        items: { anyOf: [...options, { const: 'option_2', title: 'Red' }] },
        default: ['option_0', 'option_2', 'missing']
      },
      size: { type: 'string', title: 'Size', enum: ['S', 'M'], default: 'XL' }
    })
    expect(questions.map((question) => question.options.map((option) => option.label))).toEqual([
      ['Yes', 'No (Recommended)'],
      ['Blue (Recommended)', 'Green', 'Red (Recommended)'],
      ['S', 'M']
    ])
  })

  it('seeds a number field with its default as written, unless it does not fit the field', () => {
    const questions = defaultQuestions({
      replicas: { type: 'integer', title: 'Replicas', default: 1000000 },
      cpu: { type: 'number', title: 'CPU cores', default: 0.1 },
      shards: { type: 'integer', title: 'Shards', default: 2.5 }
    })
    expect(questions.map((question) => question.freeTextInput)).toEqual([
      { initialValue: '1000000', typedValue: true },
      { initialValue: '0.1', typedValue: true },
      { typedValue: true }
    ])
  })
})

describe('ACP form choice lists longer than the card shows', () => {
  const regionForm = (choiceCount: number, extra: Record<string, unknown> = {}) => ({
    mode: 'form',
    message: 'Pick a region',
    requestedSchema: {
      properties: {
        region: {
          type: 'string',
          enum: Array.from({ length: choiceCount }, (_, index) => `region-${index + 1}`)
        },
        ...extra
      },
      required: ['region']
    }
  })

  it('refuses a form whose choices past the card limit could never be picked', () => {
    expect(() => acpFormElicitationPresentation(regionForm(64))).not.toThrow()
    expect(() => acpFormElicitationPresentation(regionForm(65))).toThrow(
      'Unsupported ACP elicitation form'
    )
  })

  it('refuses a long list past the questions the card shows only when it is required', () => {
    const textFields = Object.fromEntries(
      ['name', 'email', 'team', 'role'].map((key) => [key, { type: 'string' }])
    )
    const form = regionForm(65, { tags: { type: 'array' } })
    form.requestedSchema.properties = { ...textFields, ...form.requestedSchema.properties }
    expect(() => acpFormElicitationPresentation(form)).toThrow('Unsupported ACP elicitation form')
    form.requestedSchema.required = []
    expect(acpFormElicitationPresentation(form).body).toMatchObject({
      questions: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }, { id: 'q4' }]
    })
  })

  it('shows a long choice list when the person can type a value instead', () => {
    // Copilot and Devin take typed text as the field's value.
    expect(() => acpFormElicitationPresentation(regionForm(65), { writeIns: true })).not.toThrow()
    // A text companion takes the value the list could not show.
    const withCompanion = regionForm(65, { region_other: { type: 'string' } })
    withCompanion.requestedSchema.required = []
    expect(() => acpFormElicitationPresentation(withCompanion)).not.toThrow()
  })
})
