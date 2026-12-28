import { describe, expect, it } from 'vitest'
import { stripComments, stripCommentsAndLiteralText } from './strip-comments.mjs'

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

  it('can drop displayed text too, but never the code or strings around it', () => {
    const source = [
      'const script = `// use open(url) ${open(real)}`',
      'const row = <p title="kept">open(shown){open(real)}</p>'
    ].join('\n')
    expect(stripCommentsAndLiteralText(source, 'Example.tsx')).toBe(
      ['const script =  open(real) ', 'const row = <p title="kept"> {open(real)}</p>'].join('\n')
    )
  })

  it('refuses a file it cannot parse, so no offence is skipped', () => {
    expect(() => stripComments('const = // broken', 'broken.ts')).toThrow('broken.ts')
  })
})
