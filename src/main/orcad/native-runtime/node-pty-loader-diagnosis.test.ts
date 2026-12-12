import { describe, expect, it } from 'vitest'
import { firstErrorLine } from './node-pty-loader-diagnosis'

describe('firstErrorLine', () => {
  it('drops an emoji that straddles the 400 code unit cap instead of leaving a lone surrogate', () => {
    expect(firstErrorLine(`Error: ${'x'.repeat(392)}😀 tail`)).toBe(`Error: ${'x'.repeat(392)}`)
  })
})
