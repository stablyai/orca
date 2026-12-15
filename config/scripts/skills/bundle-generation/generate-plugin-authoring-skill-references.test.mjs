import { describe, expect, it } from 'vitest'
import { typeLabel } from './generate-plugin-authoring-skill-references.mjs'

describe('typeLabel', () => {
  it('keeps an array marker apart from the last value of a long enum or a union', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'reasonix']
    const label = typeLabel({ type: 'array', items: { type: 'string', enum: ids } })
    expect(label).toMatch(/^array, each one of a, b, .*, reasonix$/)
    expect(typeLabel({ type: 'array', items: { type: ['string', 'number'] } })).toBe(
      '(string | number)[]'
    )
    expect(typeLabel({ type: 'array', items: { type: 'string' } })).toBe('string[]')
  })
})
