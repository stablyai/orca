import { describe, expect, it } from 'vitest'
import { formatCommandArgs, splitCommandArgs } from './usage-sources-draft'

describe('usage source command arguments', () => {
  it('keeps saved argv values intact when the dialog is opened and saved again', () => {
    const saved = [
      'usage',
      '',
      'C:\\Program Files\\tool',
      'it\'s "quoted"',
      ' padded ',
      'a"b',
      "c'd"
    ]
    expect(splitCommandArgs(formatCommandArgs(saved))).toEqual(saved)
    expect(splitCommandArgs(`--path "C:\\Users\\me\\x y" ''`)).toEqual([
      '--path',
      'C:\\Users\\me\\x y',
      ''
    ])
  })
})
