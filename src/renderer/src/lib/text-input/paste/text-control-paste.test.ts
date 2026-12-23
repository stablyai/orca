// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { pasteTextIntoTextControl } from './text-control-paste'

it('serializes overlapping chunked pastes into the same textarea', async () => {
  const textarea = document.createElement('textarea')
  document.body.append(textarea)

  try {
    const options = {
      directMaxBytes: 1,
      chunkMaxBytes: 1,
      yieldToEventLoop: () => Promise.resolve()
    }
    const first = pasteTextIntoTextControl(textarea, 'ABCDE', options)
    const second = pasteTextIntoTextControl(textarea, 'ABCDE', options)
    const results = await Promise.all([first, second])

    expect(results.map((result) => result.status)).toEqual(['pasted', 'pasted'])
    expect(textarea.value).toBe('ABCDEABCDE')
  } finally {
    textarea.remove()
  }
})

it.each([
  ['direct', 64],
  ['chunked', 1]
])('writes CRLF as a single line break in a %s textarea paste', async (mode, directMaxBytes) => {
  const textarea = document.createElement('textarea')
  document.body.append(textarea)

  try {
    const result = await pasteTextIntoTextControl(textarea, 'a\r\nb\r\nc', {
      directMaxBytes,
      chunkMaxBytes: 2,
      yieldToEventLoop: () => Promise.resolve()
    })

    expect(result).toMatchObject({ status: 'pasted', mode })
    expect(textarea.value).toBe('a\nb\nc')
  } finally {
    textarea.remove()
  }
})
