import { describe, expect, it } from 'vitest'
import { htmlToText } from './google-html-text'

describe('htmlToText tag boundaries', () => {
  it('reads a quoted > as part of the attribute value, not the end of the tag', () => {
    expect(htmlToText('<p title="x > y">Visible</p>')).toBe('Visible')
    expect(htmlToText("<ul><li title='a > b'>Item</li></ul>")).toBe('- Item')
  })

  it('drops head, script, style and comment contents, including tags inside them', () => {
    expect(
      htmlToText(
        '<!DOCTYPE html><html><head><style>p > a { color: red }</style></head>' +
          '<body><script type="text/javascript">if (a < b) {}</script>' +
          '<!-- <p>Hidden</p> --><p>Visible</p></body></html>'
      )
    ).toBe('Visible')
  })

  it('reads accented letters a mail wrote as named entities', () => {
    expect(htmlToText('<p>Freundliche Gr&uuml;&szlig;e, 5 m&sup2;</p>')).toBe(
      'Freundliche Grüße, 5 m²'
    )
  })
})

describe('htmlToText links', () => {
  it('writes a hostile address as one visible token of bounded length', () => {
    const href =
      ' https://\nacme.test/a&nbsp;b&#8232;c&#x2029;d&#x202e;e&#x2066;f\u200bg\u001b[2Jh\u0000i\u0085j k?t='
    const visible =
      'https://acme.test/a%C2%A0b%E2%80%A8c%E2%80%A9d%E2%80%AEe%E2%81%A6f%E2%80%8Bg%1B[2Jh%00i%C2%85j%20k?t='
    expect(htmlToText(`<a href="${href}">Confirm</a> now`)).toBe(`Confirm (${visible}) now`)

    const link = (length: number): string => 'https://acme.test/'.padEnd(length, 'x')
    expect(htmlToText(`<a href="${link(4096)}">Confirm</a>`)).toBe(`Confirm (${link(4096)})`)
    expect(htmlToText(`<a href="${link(4097)}">Confirm</a>`)).toBe(`Confirm (${link(4096)}…)`)
  })

  it('shows where a link leads when its label names another host', () => {
    expect(
      htmlToText('<a href="https://acme.test@evil.test/login">https://acme.test/login</a>')
    ).toBe('https://acme.test/login (https://acme.test@evil.test/login)')
    expect(
      htmlToText('<a href="https://evil.test" HREF="https://acme.test">https://acme.test</a>')
    ).toBe('https://acme.test (https://evil.test)')
  })

  it('keeps link addresses when href immediately follows a quoted attribute or slash', () => {
    expect(htmlToText('<a class="btn"href="https://acme.test/confirm">Confirm</a>')).toBe(
      'Confirm (https://acme.test/confirm)'
    )
    expect(htmlToText("<a title='go'href='https://acme.test/confirm'>Confirm</a>")).toBe(
      'Confirm (https://acme.test/confirm)'
    )
    expect(htmlToText('<a/href="https://acme.test/confirm">Confirm</a>')).toBe(
      'Confirm (https://acme.test/confirm)'
    )
    expect(htmlToText('<a class="btn"/href=https://acme.test/path>Open</a>')).toBe(
      'Open (https://acme.test/path)'
    )
  })

  it('ignores an href with a stray equals sign in front, as browsers do', () => {
    expect(htmlToText('<a =href="https://acme.test">Open</a>')).toBe('Open')
    expect(htmlToText('<a class="btn"=href="https://acme.test">Open</a>')).toBe('Open')
    expect(htmlToText('<a = href="https://acme.test">Open</a>')).toBe('Open (https://acme.test)')
  })

  it('shows no address for an href whose closing quote is outside the matched tag', () => {
    expect(htmlToText('<a href="https://good.test><!--@evil.test/" x=-->Reset password</a>')).toBe(
      'Reset password'
    )
  })
})

it('keeps text on opposite sides of a horizontal rule on separate lines', () => {
  expect(htmlToText('Total: 42<HR class="divider"/>Previous: 37')).toBe('Total: 42\nPrevious: 37')
})
