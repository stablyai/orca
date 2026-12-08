import { expect, it } from 'vitest'
import { chunkText, stripAnsi } from './feishu-reply-text'

function bodyOf(chunk: string): string {
  return chunk.replace(/^\(\d+\/\d+\) /, '')
}

it('strips ANSI OSC and CSI sequences and control characters', () => {
  expect(stripAnsi('\u001b[31mred\u001b[0m and \u001b]0;title\u0007plain\u0000\u0008')).toBe(
    'red and plain'
  )
  expect(stripAnsi('\u001b]8;;https://example.org\u001b\\link\u001b]8;;\u001b\\')).toBe('link')
  expect(stripAnsi('tabs\tand\nnewlines\rstay')).toBe('tabs\tand\nnewlines\rstay')
  expect(stripAnsi('a\u202eb\u202cc\u2066d\u2069e')).toBe('abcde')
})

it('leaves a short reply as one unprefixed part', () => {
  expect(chunkText('hello')).toEqual(['hello'])
  expect(chunkText('x'.repeat(4000))).toEqual(['x'.repeat(4000)])
  expect(chunkText('   \n  ')).toEqual([])
})

it('hard-splits a line longer than the limit', () => {
  const chunks = chunkText('a'.repeat(2500), 1000)
  expect(chunks).toHaveLength(3)
  expect(chunks[0].startsWith('(1/3) ')).toBe(true)
  expect(chunks.map(bodyOf).join('')).toBe('a'.repeat(2500))
  for (const chunk of chunks) {
    expect(chunk.length).toBeLessThanOrEqual(1000)
    expect(bodyOf(chunk).length).toBeLessThanOrEqual(1000)
  }
})

it('does not split a surrogate pair', () => {
  const text = `a${'😀'.repeat(1200)}`
  const chunks = chunkText(text, 400)
  expect(chunks.length).toBeGreaterThan(1)
  for (const chunk of chunks) {
    const part = bodyOf(chunk)
    expect(part.isWellFormed()).toBe(true)
    expect(chunk.length).toBeLessThanOrEqual(400)
    expect(part.length).toBeLessThanOrEqual(400)
  }
  expect(chunks.map(bodyOf).join('')).toBe(text)
})

it('closes and reopens a code fence that crosses a part boundary', () => {
  const code = Array.from({ length: 80 }, (_, index) => `const value${index} = ${index}\n`).join('')
  const text = `before\n\`\`\`ts\n${code}\`\`\`\nafter\n`
  const chunks = chunkText(text, 400)
  expect(chunks.length).toBeGreaterThan(1)
  expect(chunks[0]).toMatch(/^\(1\/\d+\) before\n```ts\n/)
  for (const chunk of chunks) {
    const part = bodyOf(chunk)
    expect(chunk.length).toBeLessThanOrEqual(400)
    expect(part.length).toBeLessThanOrEqual(400)
    expect((part.match(/```/g) ?? []).length % 2).toBe(0)
  }
  expect(chunks.map(bodyOf).join('')).toContain('const value79 = 79')
})

it('counts the part prefix in the message limit at the boundary', () => {
  const text = 'x'.repeat(4001)
  const chunks = chunkText(text)
  expect(chunks).toHaveLength(2)
  for (const chunk of chunks) {
    expect(chunk.length).toBeLessThanOrEqual(4000)
  }
  expect(chunks.map(bodyOf).join('')).toBe(text)
})

it('never emits an empty code block or an over-limit part at a fence boundary', () => {
  const limit = 80
  const text = `\`\`\`\n${'x'.repeat(69)}\n${'y'.repeat(69)}\n`
  const chunks = chunkText(text, limit)
  expect(chunks.length).toBeGreaterThan(1)
  for (const chunk of chunks) {
    expect(chunk.length).toBeLessThanOrEqual(limit)
    expect(bodyOf(chunk)).not.toBe('```\n```\n')
  }
  expect(chunks.map(bodyOf).join('')).toContain('y'.repeat(10))
})

it('terminates when the part prefix is wider than the limit', () => {
  const text = 'x'.repeat(40)
  const chunks = chunkText(text, 8)
  expect(chunks.length).toBeGreaterThan(1)
  expect(chunks.map(bodyOf).join('')).toBe(text)
})
