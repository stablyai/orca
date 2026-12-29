import { describe, expect, it } from 'vitest'
import { formatPluginJsonValidationError } from './plugin-panel-bridge'

describe('formatPluginJsonValidationError', () => {
  it('includes the nested object path', () => {
    expect(
      formatPluginJsonValidationError('save', {
        path: ['meta', 'assignee'],
        message: 'Invalid input: expected JSON value, received undefined'
      })
    ).toBe(
      'save answered with a non-JSON value at input.meta.assignee: Invalid input: expected JSON value, received undefined'
    )
  })

  it('formats array paths and root failures', () => {
    expect(
      formatPluginJsonValidationError('load', {
        path: ['rows', 2],
        message: 'Invalid input'
      })
    ).toBe('load answered with a non-JSON value at input.rows[2]: Invalid input')
    expect(formatPluginJsonValidationError('load', undefined)).toBe(
      'load answered with a non-JSON value at input: invalid value'
    )
  })
})

it('retains nested paths from invalid union branches', () => {
  expect(
    formatPluginJsonValidationError('save', {
      code: 'invalid_union',
      path: [],
      message: 'Invalid input',
      errors: [[{ path: ['meta', 'assignee'], message: 'Invalid input: expected JSON value' }]]
    })
  ).toBe(
    'save answered with a non-JSON value at input.meta.assignee: Invalid input: expected JSON value'
  )
})
