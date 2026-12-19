import { describe, expect, it } from 'vitest'
import { htmlMessageToText, htmlToText } from './google-html-text'

describe('htmlToText', () => {
  // Outlook and Word mail carries Windows-1252 numeric references; a surrogate is not a character.
  it('reads legacy numeric references as their characters and replaces unusable ones', () => {
    expect(
      htmlToText(
        '<p>&nbsp;Outlook&#146;s &#151; dash &#x2014; &#xD800; &mdash; &amp;x&nbsp;&amp;nbsp;</p>'
      )
    ).toBe('Outlook’s — dash — � — &x &nbsp;')
  })
})

describe('htmlToText tag boundaries', () => {
  it('breaks lines at a br tag that carries attributes or a self-closing slash', () => {
    expect(htmlToText('First<br clear=all>Second')).toBe('First\nSecond')
    expect(htmlToText('First<br clear="all" >Second<BR/>Third<br />Fourth')).toBe(
      'First\nSecond\nThird\nFourth'
    )
  })

  it('reads a quoted > as part of the attribute value, not the end of the tag', () => {
    expect(htmlToText('<p title="x > y">Visible</p>')).toBe('Visible')
    expect(htmlToText("<ul><li title='a > b'>Item</li></ul>")).toBe('- Item')
  })

  it('matches tag names exactly instead of by prefix', () => {
    expect(htmlToText('<link rel=stylesheet>Visible')).toBe('Visible')
    expect(htmlToText('<pre>Code</pre><divider>Rest</divider>')).toBe('CodeRest')
    expect(
      htmlToText('<header>Visible</header><head><title>Hidden</title></head><p>Tail</p>')
    ).toBe('VisibleTail')
    expect(htmlToText('<scripted>Visible</scripted><styles>Too</styles>')).toBe('VisibleToo')
  })

  it('accepts whitespace before the closing bracket of an end tag', () => {
    expect(htmlToText('<p>First</p ><div>Second</div\n>Third')).toBe('First\nSecond\nThird')
    expect(htmlToText('<script>hidden()</script >Visible')).toBe('Visible')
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

  it('keeps a bare < that does not start a tag as text', () => {
    expect(htmlToText('<p>1 < 2 and 3 > 2</p>')).toBe('1 < 2 and 3 > 2')
  })

  it('opens a quoted value only after = and only when the quote closes', () => {
    expect(htmlToText("<p data-x=it's>Visible</p>Don't lose this")).toBe("Visible\nDon't lose this")
    expect(htmlToText('<p title="x>Visible')).toBe('Visible')
    expect(htmlToText("<p title = 'a > b' class=x>Visible")).toBe('Visible')
    expect(htmlToText('<p title="a < b">Visible</p>')).toBe('Visible')
    expect(htmlToText("<p title='1<2'>Visible</p>")).toBe('Visible')
  })

  it('keeps an end-tag-less script or style text instead of dropping the rest', () => {
    expect(htmlToText('<style>Kept<p>Tail</p>')).toBe('KeptTail')
  })

  // Each case reads in linear time; a rescan per `<` would take seconds at this size.
  it('reads malformed markup without rescanning the message for each tag', () => {
    const size = 200_000
    const cases = [
      `<${'a'.repeat(size)}`,
      '<p title="'.repeat(size / 10),
      '<p a="" '.repeat(size / 8),
      '<!x'.repeat(size / 3)
    ]
    for (const html of cases) {
      expect(htmlToText(html)).toBe(html.trim())
    }
    expect(htmlToText('<script>'.repeat(size / 8))).toBe('')
  })

  it('trims line-end whitespace in linear time', () => {
    expect(htmlToText(`${' '.repeat(200_000)}x`)).toBe('x')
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

  it('keeps list markers, block breaks and decoded entities', () => {
    expect(
      htmlToText(
        '<h1>Title</h1><ul><li>One</li><li class="x">Two</li></ul><blockquote>Q</blockquote>' +
          '<table><tr><td>Cell</td></tr></table>&lt;tag&gt;'
      )
    ).toBe('Title\n- One\n- Two\nQ\nCell\n<tag>')
  })
})

describe('htmlToText links', () => {
  it('keeps the address of a link beside its words, unless its words are the address', () => {
    expect(
      htmlToText(
        '<a href="https://acme.test"><img src="logo.png" alt="Acme"></a>' +
          '<p>Confirm your address to finish signing up.</p>' +
          '<table><tr><td class="button">\n' +
          '<a class="btn" title="a > b" data-href="#" target=_blank\n' +
          ' HREF="https://acme.test/confirm?user=42&amp;token=a%2Fb">&nbsp;Confirm email&nbsp;</a>' +
          '</td></tr></table>' +
          '<p>Or open <a href="https://acme.test/confirm/">acme.test/confirm</a>.</p>' +
          "<p>Questions? <a href='mailto:help@acme.test?subject=Sign up'>Write to us</a> or " +
          '<a href="mailto:help@acme.test">help@acme.test</a>. <a href="#top">Back to top</a></p>'
      )
    ).toBe(
      'Confirm your address to finish signing up.\n\n' +
        ' Confirm email (https://acme.test/confirm?user=42&token=a%2Fb)\n' +
        'Or open acme.test/confirm.\n' +
        'Questions? Write to us (mailto:help@acme.test?subject=Sign%20up) or help@acme.test. Back to top'
    )
  })

  it('decodes every named reference in an address once, as a browser does', async () => {
    const addressOf = (href: string): Promise<string> =>
      htmlMessageToText(`<a href="${href}">Open</a>`)
    expect(await addressOf('https://x.test/a&sol;b/&frac12;')).toBe('Open (https://x.test/a/b/½)')
    expect(await addressOf('https://x.test/?a=1&amp;sol;&&num;47;&b=2')).toBe(
      'Open (https://x.test/?a=1&sol;&#47;&b=2)'
    )
    expect(await addressOf('https://x.test/?a=1&foo;b=1&notit;&sol;')).toBe(
      'Open (https://x.test/?a=1&foo;b=1&notit;/)'
    )
    expect(await addressOf('https&colon;&sol;&sol;x.test')).toBe('Open (https://x.test)')
  })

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
})

describe('htmlToText table cells', () => {
  it('spaces cells apart only between their visible text', () => {
    expect(
      htmlToText(
        '<table><tr><th>Item</th><th>Qty</th><TH>Price</TH></tr>' +
          '<tr><td><b>Widget</b></td><td>2</td><td class="x">$3</td ></tr>' +
          '<tr><td>Gadget<td>&#160;</td><td>1</tr></table>Total'
      )
    ).toBe('Item Qty Price\nWidget 2 $3\nGadget\u00a01\nTotal')
    expect(
      htmlToText(
        '<table><tr><td></td><td>Shop now</td><td>&nbsp;</td></tr>' +
          '<tr><td><p>Left</p></td>\n  <td><p>Right</p></td></tr></table>'
      )
    ).toBe('Shop now\nLeft\n\n  Right')
  })
})
