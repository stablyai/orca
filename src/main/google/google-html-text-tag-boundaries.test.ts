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
})
