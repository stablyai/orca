import { describe, expect, it } from 'vitest'
import { htmlToText } from './google-html-text'

describe('htmlToText tag boundaries', () => {
  it('keeps blank lines between functions in pre and collapses them outside it', () => {
    expect(
      htmlToText(
        'Example\n\n\n<pre><code>def first():\n    pass\n\n\n<span>def second():</span>\n    pass</code></pre>\n\n\nDone'
      )
    ).toBe('Example\n\ndef first():\n    pass\n\n\ndef second():\n    pass\n\nDone')
  })

  it('ends the text before a block, so a code or link does not run into the next line', () => {
    expect(htmlToText('Code: 4821<div>2 days left</div>')).toBe('Code: 4821\n2 days left')
    expect(htmlToText('See https://example.com/a<p>Thanks</p>')).toBe(
      'See https://example.com/a\nThanks'
    )
    expect(htmlToText('<table><tr><td>a</td><td><div>b</div></td></tr></table>')).toBe('a b')
  })

  it('separates list items from introductory text and each other even with omitted li end tags', () => {
    expect(htmlToText('<div>Bring:<ul><li>ID<li>Tickets</ul>See you there!</div>')).toBe(
      'Bring:\n- ID\n- Tickets\nSee you there!'
    )
    expect(htmlToText('Bring:<ul> <li>ID</li> <li>Tickets</li> </ul>')).toBe(
      'Bring:\n- ID\n - Tickets'
    )
    expect(htmlToText('<table><tr>A</tr><tr><td>&nbsp;&#32;<ul><li>B<li>C</ul></table>')).toBe(
      'A\n  - B\n- C'
    )
    expect(htmlToText('<ul><li>A<ul><li>B</li></ul></li><li>C</li></ul>')).toBe('- A\n- B\n- C')
  })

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
