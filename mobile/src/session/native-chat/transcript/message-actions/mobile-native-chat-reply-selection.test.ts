// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import type { NativeChatBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { readNativeChatQuotableSelection } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import {
  replyLongPressSelectsText,
  replyQuoteSourceDataSet,
  selectedReplyId
} from './mobile-native-chat-reply-selection'

afterEach(() => {
  document.body.innerHTML = ''
  document.getSelection()?.removeAllRanges()
})

function reply(id: string, text: string): Text {
  const element = document.createElement('div')
  // react-native-web writes `dataSet` the way the DOM's own dataset does.
  Object.assign(element.dataset, replyQuoteSourceDataSet(id))
  const node = document.createTextNode(text)
  element.append(node)
  document.body.append(element)
  return node
}

it("names the reply a selected passage is from, so its ⋯ opens that reply's sheet", () => {
  reply('reply-1', 'First answer.')
  const second = reply('reply-2', 'Second answer, with the passage.')
  const range = document.createRange()
  range.setStart(second, 15)
  range.setEnd(second, 31)
  document.getSelection()?.addRange(range)

  const selected = readNativeChatQuotableSelection(document.body)

  expect(selected?.text).toBe('with the passage')
  expect(selected && selectedReplyId(selected.source)).toBe('reply-2')
})

const text = (value: string): NativeChatBlock => ({ type: 'text', text: value })

it('selects in place only where the selection tab can still reach the reply sheet', () => {
  const row = {
    platform: 'web',
    tabOffered: true,
    role: 'assistant',
    fromAgent: false,
    drawnProse: [text('Done.')]
  } as const
  expect(replyLongPressSelectsText(row)).toBe(true)
  // Native screens read no page selection.
  expect(replyLongPressSelectsText({ ...row, platform: 'ios' })).toBe(false)
  // No tab (a prompt owns the input, a queued edit, a group room): the sheet keeps Copy message and Fork.
  expect(replyLongPressSelectsText({ ...row, tabOffered: false })).toBe(false)
  expect(replyLongPressSelectsText({ ...row, role: 'user' })).toBe(false)
  expect(replyLongPressSelectsText({ ...row, fromAgent: true })).toBe(false)
  // Nothing to select: a bot's quiet result, or Markdown that draws only a rule, images or a visual.
  for (const silent of [
    '  ',
    '---',
    '![chart](/tmp/chart.png)',
    '![chart](https://example.com/chart_(1).png) ![b](/tmp/b.png "B")',
    "![chart](/tmp/chart.png 'Chart')",
    '![chart](/tmp/chart.png (Chart))',
    // An undrawn SVG falls back to a tap target whose label cannot be selected.
    '![diagram](https://example.com/diagram.svg)',
    '::orca-visual{file="chart.html"}'
  ]) {
    expect(replyLongPressSelectsText({ ...row, drawnProse: [text(silent)] })).toBe(false)
  }
  for (const selectable of [
    'Done.\n\n---',
    '\u{1F44D}',
    '`![chart](chart.png)`',
    // A relative path the renderer cannot draw stays a link.
    "![chart](chart.png 'Chart')",
    // markdown-it rejects the nested title, so the line draws as text.
    '![x](/tmp/a.png (b(c))',
    // The blank line ends the image paragraph, so the indented line draws as code.
    '![a](/tmp/a.png)\n\n    ![b](/tmp/b.png)'
  ]) {
    expect(replyLongPressSelectsText({ ...row, drawnProse: [text(selectable)] })).toBe(true)
  }
})
