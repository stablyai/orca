import { describe, expect, it } from 'vitest'
import { htmlToText } from './google-html-text'

describe('htmlToText', () => {
  // Outlook and Word mail carries Windows-1252 numeric references; a surrogate is not a character.
  it('reads legacy numeric references as their characters and replaces unusable ones', () => {
    expect(
      htmlToText(
        '<p>&nbsp;Outlook&#146;s &#151; dash &#x2014; &#xD800; &mdash; &amp;x&nbsp;&amp;nbsp;</p>'
      )
    ).toBe('Outlook’s — dash — � — &x &nbsp;')
  })

  it('turns only the valid lowercase nbsp entity into a space', () => {
    expect(htmlToText('<p>A&nbsp;B</p>')).toBe('A B')
    expect(htmlToText('<p>A&Nbsp;B</p>')).toBe('A&Nbsp;B')
    expect(htmlToText('<p>A&NBSP;B</p>')).toBe('A&NBSP;B')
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

  it('keeps list markers, block breaks and decoded entities', () => {
    expect(
      htmlToText(
        '<h1>Title</h1><ul><li>One</li><li class="x">Two</li></ul><blockquote>Q</blockquote>' +
          '<table><tr><td>Cell</td></tr></table>&lt;tag&gt;'
      )
    ).toBe('Title\n- One\n- Two\nQ\nCell\n<tag>')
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
