import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { ProviderStderrTail, providerStderrDetail } from './provider-stderr-tail'

const MAX = 16

function capture(chunks: string[]): { lines: [string, boolean][]; tail: string } {
  const child = { stdout: new PassThrough(), stderr: new PassThrough() }
  const lines: [string, boolean][] = []
  const tail = new ProviderStderrTail(child, {
    stderrLineMaxChars: MAX,
    onStderrLine: (line, cut) => {
      lines.push([line, cut])
      return false
    }
  })
  chunks.forEach((chunk) => child.stderr.write(chunk))
  tail.detach()
  return { lines, tail: tail.read() }
}

describe('ProviderStderrTail line cap', () => {
  it('cuts an overlong line and drops it from the tail however the stream chunks it', () => {
    const input = `${'a'.repeat(20)}https://secret.example/token\nkeep\n${'b'.repeat(MAX)}\n`
    const expected = {
      lines: [
        ['a'.repeat(MAX), true],
        ['keep', false],
        ['b'.repeat(MAX), false]
      ],
      tail: `keep\n${'b'.repeat(MAX)}\n`
    }

    expect(capture([input])).toEqual(expected)
    for (let split = 1; split < input.length; split++) {
      expect(capture([input.slice(0, split), input.slice(split)])).toEqual(expected)
    }
    expect(capture([...input])).toEqual(expected)
  })
})

describe('providerStderrDetail', () => {
  it('caps the error detail without splitting a surrogate pair at the limit', () => {
    expect(providerStderrDetail(`  ${'a'.repeat(399)}😀tail\n`)).toBe('a'.repeat(399))
  })
})
