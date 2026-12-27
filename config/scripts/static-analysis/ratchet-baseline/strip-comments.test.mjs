import { describe, expect, it } from 'vitest'
import { stripComments } from './strip-comments.mjs'

describe('stripComments', () => {
  it('drops comments and keeps everything that only looks like one', () => {
    const source = [
      "const glob = '**/*'",
      'window.open(url)',
      "const other = '**/*' // window.open(gone)",
      'const pattern = /[/*]"/',
      'const template = `${list /* gone */}//kept`',
      'const link = <a>https://kept /* kept */{/* gone */}</a>'
    ].join('\n')
    expect(stripComments(source, 'Example.tsx')).toBe(
      [
        "const glob = '**/*'",
        'window.open(url)',
        "const other = '**/*'  ",
        'const pattern = /[/*]"/',
        'const template = `${list  }//kept`',
        'const link = <a>https://kept /* kept */{ }</a>'
      ].join('\n')
    )
  })

  it('refuses a file it cannot parse, so no offence is skipped', () => {
    expect(() => stripComments('const = // broken', 'broken.ts')).toThrow('broken.ts')
  })
})
