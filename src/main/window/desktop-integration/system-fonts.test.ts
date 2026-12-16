import { describe, expect, it } from 'vitest'
import { parseFcListFamilies } from './system-fonts'

describe('parseFcListFamilies', () => {
  it('splits on unescaped commas and unescapes fontconfig names', () => {
    const output = [
      'Unifont\\-JP',
      'Inter Display,Inter Display Thin',
      'IPAGothic,IPAゴシック',
      'A\\,B\\\\,C\\:D',
      ''
    ].join('\n')

    expect(parseFcListFamilies(output)).toEqual([
      'Unifont-JP',
      'Inter Display',
      'Inter Display Thin',
      'IPAGothic',
      'IPAゴシック',
      'A,B\\',
      'C:D'
    ])
  })
})
