import { describe, expect, it } from 'vitest'
import { parseLsofCwdOutput } from './blocking-directory-processes'

const ZWJ = String.fromCodePoint(0x200d)
const ZWNJ = String.fromCodePoint(0x200c)

describe('parseLsofCwdOutput', () => {
  it('matches processes whose cwd contains lsof \\xNN-escaped ZWJ and ZWNJ bytes', () => {
    const zwjPrefix = `/tmp/🧑${ZWJ}💻 code`
    const zwnjPrefix = `/tmp/dir${ZWNJ}name`
    const stdout = [
      'p101',
      'cnode',
      'n/tmp/🧑\\xe2\\x80\\x8d💻 code/app',
      'p202',
      'czsh',
      'n/tmp/dir\\xe2\\x80\\x8cname',
      'p303',
      'cnode',
      'n/tmp/other/app',
      'p404',
      'cself',
      'n/tmp/🧑\\xe2\\x80\\x8d💻 code'
    ].join('\n')

    expect(parseLsofCwdOutput(stdout, [zwjPrefix, zwnjPrefix], 404)).toEqual([
      { pid: 101, name: 'node' },
      { pid: 202, name: 'zsh' }
    ])
  })

  it('decodes doubled backslashes before literal \\xNN sequences', () => {
    const stdout = ['p505', 'cnode', 'n/tmp/\\\\x41 literal/work'].join('\n')

    expect(parseLsofCwdOutput(stdout, ['/tmp/\\x41 literal'], 999)).toEqual([
      { pid: 505, name: 'node' }
    ])
  })
})
