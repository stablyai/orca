import { describe, expect, it } from 'vitest'
import { acpFormElicitationPresentation } from './acp-form-elicitation'

// Regression coverage for the CR follow-up on PR #58826. Both cases need a text
// companion next to an array field: with one, typed text goes to the companion and
// the array's own `values` stays empty, which used to be written as `[]`.
function form(options: {
  companion: string
  items: unknown
  required?: string[]
}): ReturnType<typeof acpFormElicitationPresentation> {
  return acpFormElicitationPresentation({
    mode: 'form',
    message: 'Pick deploy features',
    requestedSchema: {
      properties: {
        features: { type: 'array', title: 'Features', items: options.items, minItems: 1 },
        [options.companion]: { type: 'string', title: 'Other features' },
        note: { type: 'string', title: 'Note' }
      },
      required: options.required ?? ['note']
    }
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function accepted(reply: unknown): Record<string, unknown> | null {
  if (!isRecord(reply) || reply.action !== 'accept' || !isRecord(reply.content)) {
    return null
  }
  return reply.content
}

function reply(
  presentation: ReturnType<typeof acpFormElicitationPresentation>,
  other?: string
): Record<string, unknown> | null {
  return accepted(
    presentation.reply({
      kind: 'answers',
      answers: [
        { questionId: 'q1', optionIds: [], ...(other === undefined ? {} : { other }) },
        { questionId: 'q2', optionIds: [], other: 'ship it' }
      ]
    })
  )
}

describe('optional choice arrays and minItems', () => {
  it('does not write an empty array for a typed-only answer with a _custom companion', () => {
    const content = reply(
      form({ companion: 'features_custom', items: { enum: ['auth', 'billing'] } }),
      'red'
    )
    // Typed text belongs to the companion; the array has no selection, so the key
    // must be left out rather than sent as [] against minItems: 1.
    expect(content).not.toHaveProperty('features')
    expect(content?.features_custom).toBe('red')
  })

  it('records the "other" marker when the companion uses the __other suffix', () => {
    const content = reply(
      form({
        companion: 'features__other',
        items: {
          anyOf: [
            { const: 'auth', title: 'Auth' },
            { const: 'other', title: 'Other' }
          ]
        }
      }),
      'Teal'
    )
    // The field declares the "other" choice, so a typed answer must also mark it.
    expect(content?.features).toEqual(['other'])
    expect(content?.features__other).toBe('Teal')
  })

  it('leaves the key out when the optional array is skipped entirely (control)', () => {
    const content = reply(
      form({ companion: 'features_custom', items: { enum: ['auth', 'billing'] } })
    )
    expect(content).not.toHaveProperty('features')
  })

  it('keeps writing [] for a required array answered without a choice value', () => {
    const presentation = form({
      companion: 'features_other',
      items: {
        anyOf: [
          { const: 'auth', title: 'Auth' },
          { const: 'other', title: 'Other' }
        ]
      },
      required: ['features', 'note']
    })
    const content = accepted(
      presentation.reply({
        kind: 'answers',
        answers: [
          // An attachment is the remaining answer that leaves `values` empty: a
          // typed-only answer needs a companion, and that text fills the marker.
          { questionId: 'q1', optionIds: [], attachments: ['/host/shot.png'] },
          { questionId: 'q2', optionIds: [], other: 'ship it' }
        ]
      })
    )
    // Current semantics: a required key stays present so the form content still
    // satisfies `required`; whether the typed answer should count as an "other"
    // item is a product decision tracked outside this fix.
    expect(content?.features).toEqual([])
  })
})
