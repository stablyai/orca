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
    // The tag name ends where attributes begin, so an unclosed run is read once, not per name length.
    const unclosed = `<${'a'.repeat(50_000)}`
    expect(htmlToText(unclosed)).toBe(unclosed)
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
