import { describe, expect, it } from 'vitest'
import { boundRemoteToolValue } from './agent-tool-payload-bounds'

describe('remote tool value bounds', () => {
  it('preserves priority keys and bounds unicode, structure and bytes idempotently', () => {
    const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`key${i}`, i]))
    const result = boundRemoteToolValue({ ...many, command: 'run' })
    if (
      typeof result !== 'object' ||
      result === null ||
      !('command' in result) ||
      !('[truncatedKeys]' in result)
    ) {
      throw new Error('expected bounded object')
    }
    expect(result.command).toBe('run')
    expect(result['[truncatedKeys]']).toBe(7)
    expect(boundRemoteToolValue(result)).toEqual(result)
    expect(boundRemoteToolValue(`${'a'.repeat(8191)}😀`)).toBe(`${'a'.repeat(8191)}... [truncated]`)
    const large = boundRemoteToolValue(Array.from({ length: 64 }, () => '😀'.repeat(8192)))
    expect(new TextEncoder().encode(JSON.stringify(large)).length).toBeLessThanOrEqual(32768)
    expect(boundRemoteToolValue(large)).toEqual(large)
    const whole = 'a'.repeat(8000)
    const shrunk = boundRemoteToolValue(Array.from({ length: 5 }, () => whole))
    expect(Array.isArray(shrunk) ? shrunk.filter((item) => item === whole) : []).toHaveLength(4)
    const circular: Record<string, unknown> = { big: 3n, nan: Number.NaN, infinity: Infinity }
    circular.self = circular
    expect(boundRemoteToolValue(circular)).toEqual({
      big: '3',
      nan: null,
      infinity: null,
      self: '[circular]'
    })
  })
})
