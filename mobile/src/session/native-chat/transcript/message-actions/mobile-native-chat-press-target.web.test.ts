// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR,
  MOBILE_MARKDOWN_BLOCKS_ATTR,
  MOBILE_MARKDOWN_SOURCE_LINES_ATTR
} from '../../../../components/markdown/mobile-markdown-blocks-marker'
import { readPressQuoteTargetFromDom } from './mobile-native-chat-press-target.web'
import {
  scrollSelectedRangeIntoView,
  selectTextRangeInElement,
  selectedTextInElement
} from '../../composer/quotes/use-mobile-native-chat-selection-quote.web'
import {
  resolveInitialParagraphSelection,
  splitMessageParagraphs
} from './mobile-native-chat-message-quote'

afterEach(() => {
  document.body.innerHTML = ''
  document.getSelection()?.removeAllRanges()
})

describe('readPressQuoteTargetFromDom', () => {
  it('resolves the pressed paragraph block index and text from direct and nested inline targets', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="">
        <div dir="auto">First paragraph.</div>
        <div dir="auto">Second paragraph with <strong>bold</strong> text.</div>
        <div dir="auto">Third paragraph.</div>
      </div>
    `
    document.body.append(bubble)

    const blocks = bubble.querySelector(`[${MOBILE_MARKDOWN_BLOCKS_ATTR}]`)!
    const strong = blocks.querySelector('strong')!
    const third = blocks.children[2]

    expect(readPressQuoteTargetFromDom(strong, bubble)).toEqual({
      paragraphIndex: 1,
      pressedText: 'Second paragraph with bold text.'
    })
    expect(readPressQuoteTargetFromDom(third, bubble)).toEqual({
      paragraphIndex: 2,
      pressedText: 'Third paragraph.'
    })
    expect(readPressQuoteTargetFromDom(null, null)).toBeUndefined()
  })

  it('picks the closest block vertically across multiple markdown roots on container padding', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="0">
        <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">First block.</div>
      </div>
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="14">
        <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">Second block.</div>
      </div>
    `
    document.body.append(bubble)
    const roots = [...bubble.querySelectorAll(`[${MOBILE_MARKDOWN_BLOCKS_ATTR}]`)]
    const first = roots[0].children[0]
    const second = roots[1].children[0]
    bubble.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 300, height: 100 })
    first.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 300, height: 40 })
    second.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 150, width: 300, height: 50 })

    expect(readPressQuoteTargetFromDom(bubble, bubble, 175)).toEqual({
      paragraphIndex: 1,
      pressedText: 'Second block.',
      sourceLines: { startLine: 0, endLine: 1, blockStartOffset: 14 },
      verticalRatio: 0.75
    })
  })

  it('preserves nested list items, blockquotes, and message-relative identity across text blocks', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="0">
        <div class="list">
          <div class="item" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">
            <span>•</span>
            <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">Alpha.</div>
          </div>
          <div class="item" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="2:3">
            <span>•</span>
            <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="2:3">Beta.</div>
          </div>
        </div>
        <div class="quote">
          <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="4:5">Quoted line.</div>
        </div>
      </div>
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="42">
        <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">Alpha.</div>
      </div>
    `
    document.body.append(bubble)

    const roots = [...bubble.querySelectorAll(`[${MOBILE_MARKDOWN_BLOCKS_ATTR}]`)]
    const beta = roots[0].querySelectorAll('[dir="auto"]')[1]
    const quoted = roots[0].querySelectorAll('[dir="auto"]')[2]
    const repeatedAlpha = roots[1].querySelector('[dir="auto"]')!

    expect(readPressQuoteTargetFromDom(beta, bubble)).toEqual({
      paragraphIndex: 1,
      pressedText: 'Beta.',
      sourceLines: { startLine: 2, endLine: 3, blockStartOffset: 0 }
    })
    expect(readPressQuoteTargetFromDom(quoted, bubble)).toEqual({
      paragraphIndex: 2,
      pressedText: 'Quoted line.',
      sourceLines: { startLine: 4, endLine: 5, blockStartOffset: 0 }
    })
    expect(readPressQuoteTargetFromDom(repeatedAlpha, bubble)).toEqual({
      paragraphIndex: 3,
      pressedText: 'Alpha.',
      sourceLines: { startLine: 0, endLine: 1, blockStartOffset: 42 }
    })
  })

  it('omits sourceLines when blockStartOffset is unavailable so transformed blocks fall back to pressedText', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="">
        <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">First paragraph.</div>
        <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="2:3">Second paragraph.</div>
      </div>
    `
    document.body.append(bubble)

    const first = bubble.querySelector('[dir="auto"]')!
    const target = readPressQuoteTargetFromDom(first, bubble)
    expect(target).toEqual({
      paragraphIndex: 0,
      pressedText: 'First paragraph.'
    })

    const copyText = '@/tmp/note.txt\n\nFirst paragraph.\n\nSecond paragraph.'
    const resolved = resolveInitialParagraphSelection(copyText, target)
    expect(copyText.slice(resolved!.start, resolved!.end)).toBe('First paragraph.')
  })

  it('retains unmarked blocks like Markdown tables in hit-test entries alongside marked paragraphs', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="0">
        <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">Introduction.</div>
        <div class="table-wrap">
          <div class="row"><span>Memory</span><span>512Mi</span></div>
        </div>
      </div>
    `
    document.body.append(bubble)

    const cell = bubble.querySelectorAll('span')[1]
    expect(readPressQuoteTargetFromDom(cell, bubble)).toEqual({
      paragraphIndex: 1,
      pressedText: 'Memory512Mi'
    })
  })

  it('retains unmarked blocks nested beside marked paragraphs inside blockquotes', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="0">
        <div class="blockquote">
          <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">Note.</div>
          <div class="table-wrap">
            <div class="row"><span>Memory</span><span>512Mi</span></div>
          </div>
        </div>
      </div>
    `
    document.body.append(bubble)

    const note = bubble.querySelector('[dir="auto"]')!
    const cell = bubble.querySelectorAll('span')[1]
    bubble.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 300, height: 120 })
    note.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 300, height: 40 })
    const tableWrap = bubble.querySelector('.table-wrap')!
    tableWrap.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 0, y: 150, width: 300, height: 60 })

    expect(readPressQuoteTargetFromDom(cell, bubble, 120)).toEqual({
      paragraphIndex: 1,
      pressedText: 'Memory512Mi',
      verticalRatio: (120 - 100) / 120
    })
  })

  it('selects a table after a tight list both with sourceLines and via unmarked fallback', () => {
    const message = '- A\n- B\n\n| H | V |\n| --- | --- |\n| M | 512Mi |\n\nTrailing.'
    const unmarkedBubble = document.createElement('div')
    unmarkedBubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="0">
        <div class="list">
          <div class="item" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">
            <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">A</div>
          </div>
          <div class="item" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="1:2">
            <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="1:2">B</div>
          </div>
        </div>
        <div class="table-wrap">
          <div class="row"><span>H</span><span>V</span></div>
          <div class="row"><span>M</span><span>512Mi</span></div>
        </div>
        <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="7:8">Trailing.</div>
      </div>
    `
    document.body.append(unmarkedBubble)

    const cell = unmarkedBubble.querySelectorAll('span')[3]
    const fallbackTarget = readPressQuoteTargetFromDom(cell, unmarkedBubble)
    const fallbackRange = resolveInitialParagraphSelection(message, fallbackTarget)
    expect(message.slice(fallbackRange!.start, fallbackRange!.end)).toBe(
      '| H | V |\n| --- | --- |\n| M | 512Mi |'
    )

    // With sourceLines attached to the rendered table wrapper, sourceLines resolves directly.
    const tableWrap = unmarkedBubble.querySelector('.table-wrap')!
    tableWrap.setAttribute(MOBILE_MARKDOWN_SOURCE_LINES_ATTR, '3:6')
    const markedTarget = readPressQuoteTargetFromDom(cell, unmarkedBubble)
    expect(markedTarget?.sourceLines).toEqual({ startLine: 3, endLine: 6, blockStartOffset: 0 })
    const markedRange = resolveInitialParagraphSelection(message, markedTarget)
    expect(message.slice(markedRange!.start, markedRange!.end)).toBe(
      '| H | V |\n| --- | --- |\n| M | 512Mi |'
    )
  })

  it('resolves the nearest contained leaf paragraph when pressing a nested list-item wrapper', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="0">
        <div class="list">
          <div class="item" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:3">
            <span class="bullet">•</span>
            <div class="body">
              <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">Parent</div>
              <div class="sublist">
                <div class="item" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="1:2">
                  <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="1:2">Child A</div>
                </div>
                <div class="item" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="2:3">
                  <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="2:3">Child B</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `
    document.body.append(bubble)

    const bullet = bubble.querySelector('.bullet')!
    const [parentLeaf, childALeaf, childBLeaf] = [...bubble.querySelectorAll('[dir="auto"]')]
    bubble.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 300, height: 120 })
    parentLeaf.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 20, y: 100, width: 260, height: 30 })
    childALeaf.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 40, y: 140, width: 240, height: 30 })
    childBLeaf.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 40, y: 180, width: 240, height: 30 })

    expect(readPressQuoteTargetFromDom(bullet, bubble, 112)).toEqual({
      paragraphIndex: 0,
      pressedText: 'Parent',
      sourceLines: { startLine: 0, endLine: 1, blockStartOffset: 0 },
      verticalRatio: 0.1
    })
  })

  it('retains unmarked body blocks inside marked list items while skipping bullet markers', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = `
      <div ${MOBILE_MARKDOWN_BLOCKS_ATTR}="" ${MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR}="0">
        <div class="list">
          <div class="item" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:5">
            <span class="bullet">•</span>
            <div class="body">
              <div dir="auto" ${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}="0:1">Intro text</div>
              <div class="details-block">
                <span>Build log summary</span>
              </div>
              <div class="image-block">
                <span>Architecture diagram</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `
    document.body.append(bubble)

    const bullet = bubble.querySelector('.bullet')!
    const detailsSpan = bubble.querySelector('.details-block span')!
    const imageSpan = bubble.querySelector('.image-block span')!

    // Pressing the unmarked <details> or image block inside listItemBody resolves directly to that block.
    expect(readPressQuoteTargetFromDom(detailsSpan, bubble)).toEqual({
      paragraphIndex: 1,
      pressedText: 'Build log summary'
    })
    expect(readPressQuoteTargetFromDom(imageSpan, bubble)).toEqual({
      paragraphIndex: 2,
      pressedText: 'Architecture diagram'
    })
    // Pressing the bullet marker still skips the bullet and resolves to Intro text.
    expect(readPressQuoteTargetFromDom(bullet, bubble)).toEqual({
      paragraphIndex: 0,
      pressedText: 'Intro text',
      sourceLines: { startLine: 0, endLine: 1, blockStartOffset: 0 }
    })
  })
})

describe('selectTextRangeInElement, scrollSelectedRangeIntoView, and widening selection', () => {
  it('selects the pressed paragraph initially and reads widened selections', () => {
    const message = 'First point.\n\nSecond point.\n\nThird point.'
    const body = document.createElement('div')
    body.textContent = message
    document.body.append(body)

    const initial = resolveInitialParagraphSelection(message, { paragraphIndex: 1 })!
    expect(selectTextRangeInElement(body, initial)).toBe(true)
    expect(selectedTextInElement(body)).toBe('Second point.')

    // Widen the DOM selection to include the third paragraph too.
    const spans = splitMessageParagraphs(message)
    const widened = { start: initial.start, end: spans[2].end }
    expect(selectTextRangeInElement(body, widened)).toBe(true)
    expect(selectedTextInElement(body)).toBe('Second point.\n\nThird point.')

    document.getSelection()?.removeAllRanges()
    expect(selectedTextInElement(body)).toBeNull()
  })

  it('handles ranges spanning multiple text nodes', () => {
    const body = document.createElement('div')
    body.append(document.createTextNode('Hello '), document.createTextNode('world!'))
    document.body.append(body)

    expect(selectTextRangeInElement(body, { start: 3, end: 11 })).toBe(true)
    expect(selectedTextInElement(body)).toBe('lo world')
  })

  it('scrolls an off-screen bottom selection into view once while leaving visible top selections at 0', () => {
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    Object.defineProperty(scroller, 'clientHeight', { value: 780, configurable: true })
    Object.defineProperty(scroller, 'scrollHeight', { value: 1200, configurable: true })
    scroller.scrollTop = 0
    scroller.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 0, y: 64, width: 390, height: 780 })

    const body = document.createElement('div')
    const message = Array.from({ length: 19 }, (_, idx) => `Item ${idx + 1}`).join('\n\n')
    body.textContent = message
    scroller.append(body)
    document.body.append(scroller)

    // Item 19 lies below the 844 px viewport (y=867..885): scrolls cleanly into view.
    const lastSpan = splitMessageParagraphs(message).at(-1)!
    expect(selectTextRangeInElement(body, { start: lastSpan.start, end: lastSpan.end })).toBe(true)
    const lastRange = document.getSelection()!.getRangeAt(0)
    lastRange.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 16, y: 867, width: 120, height: 18 })
    expect(scrollSelectedRangeIntoView(body)).toBe(true)
    expect(scroller.scrollTop).toBeGreaterThan(0)
    // Bottom of range (885) - bottom of scroller (64 + 780 = 844) + 16px comfort margin = 57.
    expect(scroller.scrollTop).toBe(57)

    // Item 1 is already inside the viewport (y=80..98): scrollTop stays 0.
    scroller.scrollTop = 0
    const firstSpan = splitMessageParagraphs(message)[0]
    expect(selectTextRangeInElement(body, { start: firstSpan.start, end: firstSpan.end })).toBe(
      true
    )
    const firstRange = document.getSelection()!.getRangeAt(0)
    firstRange.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 16, y: 80, width: 120, height: 18 })
    expect(scrollSelectedRangeIntoView(body)).toBe(false)
    expect(scroller.scrollTop).toBe(0)
  })
})
