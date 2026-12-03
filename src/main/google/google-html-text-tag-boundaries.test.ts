import { expect, it } from 'vitest'
import { htmlToText } from './google-html-text'

it('keeps visible text and line breaks while consuming complete HTML tags', () => {
  expect(
    htmlToText(
      '<p title="x > y">First<br clear="all">Second</p ><link rel="stylesheet"><ul><li title=\'a > b\'>Third</li></ul><!-- <p>Hidden</p> -->'
    )
  ).toBe('First\nSecond\n- Third')
  expect(htmlToText('<header>Visible</header><head><title>Hidden</title></head><p>Tail</p>')).toBe(
    'VisibleTail'
  )
  expect(htmlToText('<span title="<!--">Visible</span><!-- comment -->Tail')).toBe('VisibleTail')
  expect(htmlToText('<span title="<head>">Visible</span><head>Hidden</head>Tail')).toBe(
    'VisibleTail'
  )
  expect(htmlToText('<head><!-- </head> --><title>Hidden</title></head><p>Visible</p>')).toBe(
    'Visible'
  )
  expect(htmlToText('<head><meta title="</head>"><title>Hidden</title></head><p>Visible</p>')).toBe(
    'Visible'
  )
  expect(
    htmlToText('<head><script>const close = "</head>"</script>Hidden</head><p>Visible</p>')
  ).toBe('Visible')
  expect(htmlToText('<head><title>Hidden</title><body class="mail">Visible</body>')).toBe('Visible')
  expect(htmlToText('<head><title>Hidden</title><p>Visible</p>')).toBe('Visible')
  expect(htmlToText('<head><title>Hidden</title><span>Visible</span>')).toBe('Visible')
  for (const tag of ['b', 'strong', 'em', 'mail-content']) {
    expect(htmlToText(`<head><title>Hidden</title><${tag}>Visible</${tag}>`)).toBe('Visible')
  }
  expect(
    htmlToText(
      '<head><title>A <span>title</span></title><template><template><p>Hidden</p></template><span>Hidden</span></template><body>Visible</body>'
    )
  ).toBe('Visible')
  expect(htmlToText('<head><noframes><p>Hidden</p></noframes></head><p>Visible</p>')).toBe(
    'Visible'
  )
  expect(htmlToText('<head><meta charset="utf-8">Visible')).toBe('Visible')
  expect(htmlToText('<head><meta charset="utf-8">Visible<!-- </head> -->Tail')).toBe('VisibleTail')
  expect(htmlToText('<head><meta charset="utf-8">First<p>Second</p>')).toBe('FirstSecond')
  expect(htmlToText('<head><template><p>Hidden</p>')).toBe('')
  expect(htmlToText('<head><script>const body = "<p>Hidden</p>"')).toBe('')
})
