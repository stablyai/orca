import { describe, expect, it } from 'vitest'
import type { DetailsHtmlBlock } from './details-markdown-html'
import {
  detailsBodyHtmlToMarkdown,
  isEditableDetailsHtmlBlock,
  matchDetailsHtmlBlock
} from './details-markdown-html'

function editable(markdown: string): boolean {
  const start = markdown.search(/<details/i)
  const block: DetailsHtmlBlock | null = matchDetailsHtmlBlock(markdown, start)
  if (!block) {
    throw new Error(`no details block found in: ${markdown}`)
  }
  return isEditableDetailsHtmlBlock(block)
}

const GENERIC_SUMMARY = [
  '<details open>',
  '<summary>Fix `Array<string>`</summary>',
  '',
  'Returns `Promise<Response>`',
  '',
  '</details>',
  '',
  'Type here'
].join('\n')

describe('isEditableDetailsHtmlBlock', () => {
  it('keeps a toggle editable when inline code in the summary contains a generic', () => {
    expect(editable(GENERIC_SUMMARY)).toBe(true)
  })

  it('keeps a toggle editable when a fenced block holds JSX', () => {
    const markdown = [
      '<details>',
      '<summary>Example</summary>',
      '',
      '```jsx',
      '<Button label="hi" />',
      '```',
      '',
      '</details>'
    ].join('\n')
    expect(editable(markdown)).toBe(true)
  })

  it('keeps a toggle editable when a fenced block holds a details example', () => {
    const markdown = [
      '<details>',
      '<summary>Wrapper</summary>',
      '',
      '```html',
      '<details><summary>inner</summary>body</details>',
      '```',
      '',
      '</details>'
    ].join('\n')
    expect(editable(markdown)).toBe(true)
  })

  it('keeps the issue sample editable end to end', () => {
    const markdown = [
      '<details open>',
      '<summary>Fix `Array<string>`</summary>',
      '',
      'Returns `Promise<Response>`',
      '',
      '</details>'
    ].join('\n')
    expect(editable(markdown)).toBe(true)
  })

  it('still rejects raw tags outside code', () => {
    const markdown = [
      '<details>',
      '<summary>Title</summary>',
      '',
      '<img src="x.png">',
      '',
      '</details>'
    ].join('\n')
    expect(editable(markdown)).toBe(false)
  })

  it('still rejects an unpaired backtick run that leaves a raw tag', () => {
    const markdown = [
      '<details>',
      '<summary>Title</summary>',
      '',
      'use `Array<string> here',
      '',
      '</details>'
    ].join('\n')
    expect(editable(markdown)).toBe(false)
  })
})

describe('detailsBodyHtmlToMarkdown', () => {
  it('keeps p and br inside fenced code blocks', () => {
    const body = ['```html', '<p>one<br>two</p>', '```'].join('\n')
    expect(detailsBodyHtmlToMarkdown(body)).toBe(body)
  })

  it('still converts paragraphs and breaks outside code', () => {
    expect(detailsBodyHtmlToMarkdown('<p>one</p><br>two')).toBe('one\n\n\ntwo')
  })
})
