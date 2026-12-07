import { describe, expect, it } from 'vitest'
import { defaultMonacoEditContext } from './monaco-windows-ime-input'

describe('defaultMonacoEditContext', () => {
  it('defaults Windows editors to the textarea input path without overriding an explicit choice', () => {
    expect(defaultMonacoEditContext(undefined, true)).toEqual({ editContext: false })
    expect(defaultMonacoEditContext({ editContext: true }, true)).toEqual({ editContext: true })
  })

  it('leaves options untouched on other platforms', () => {
    const options = { editContext: undefined }
    expect(defaultMonacoEditContext(options, false)).toBe(options)
  })
})
