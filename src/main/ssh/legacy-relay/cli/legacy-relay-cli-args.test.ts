import { describe, expect, it } from 'vitest'
import { numberFlag, parseLegacyRelayCliArgs } from './legacy-relay-cli-args'

describe('legacy relay CLI numeric flags', () => {
  it.each(['', ' ', '\t\n'])(
    'rejects a blank value instead of converting it to zero: %j',
    (value) => {
      const { flags } = parseLegacyRelayCliArgs(['orchestration', 'ask', `--timeout-ms=${value}`])

      expect(() => numberFlag(flags, 'timeout-ms')).toThrow(
        'Invalid numeric value for --timeout-ms'
      )
    }
  )

  it('parses a numeric value', () => {
    const { flags } = parseLegacyRelayCliArgs(['orchestration', 'ask', '--timeout-ms=2500'])

    expect(numberFlag(flags, 'timeout-ms')).toBe(2500)
  })
})
