import { describe, expect, it } from 'vitest'
import { formatSecretList } from './secret-list'

describe('formatSecretList', () => {
  it('shows names and state, never values', () => {
    expect(
      formatSecretList({
        cloud: true,
        secrets: [
          {
            name: 'DB_URL',
            hasValue: true,
            declared: true,
            required: true,
            description: 'Test database'
          },
          { name: 'NPM_TOKEN', hasValue: false, declared: true, required: true }
        ]
      })
    ).toEqual(['DB_URL     set  Test database', 'NPM_TOKEN  not set (required)'])
  })

  it('says how to ask for one when there are none', () => {
    expect(formatSecretList({ cloud: true, secrets: [] })[0]).toContain('orca secret request')
  })
})
