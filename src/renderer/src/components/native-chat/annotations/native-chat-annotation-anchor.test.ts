// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  readNativeChatAnnotationAnchor,
  resolveNativeChatAnnotationRange
} from './native-chat-annotation-anchor'

afterEach(() => {
  document.body.replaceChildren()
  window.getSelection()?.removeAllRanges()
})

function reply(root: HTMLElement, id: string, parts: string[], quotable = true): HTMLElement {
  const row = document.createElement('div')
  row.dataset.nativeChatMessageId = id
  const source = document.createElement('div')
  if (quotable) {
    source.dataset.nativeChatQuoteSource = ''
  }
  for (const part of parts) {
    const span = document.createElement('span')
    span.textContent = part
    source.append(span)
  }
  row.append(source)
  root.append(row)
  return source
}

function selection(source: HTMLElement, start: number, end: number): Range {
  const text = source.firstChild?.firstChild
  if (!text) {
    throw new Error('Missing text')
  }
  const range = document.createRange()
  range.setStart(text, start)
  range.setEnd(text, end)
  return range
}

describe('native chat annotation anchors', () => {
  it('anchors an assistant reply before its copy controls become available', () => {
    const root = document.createElement('div')
    const source = reply(root, 'working-reply', ['control signal'])
    source.parentElement?.removeAttribute('data-native-chat-message-id')
    source.parentElement?.setAttribute('data-native-chat-annotation-message-id', 'working-reply')
    const anchor = readNativeChatAnnotationAnchor(root, selection(source, 0, 7))
    expect(anchor).toEqual({ messageId: 'working-reply', quote: 'control', startOffset: 0 })
    if (!anchor) {
      throw new Error('Missing anchor')
    }
    expect(resolveNativeChatAnnotationRange(root, anchor)?.toString()).toBe('control')
  })

  it('captures a cloned range after selection is gone and resolves the repeated quote in its original message', () => {
    const root = document.createElement('div')
    document.body.append(root)
    reply(root, 'first', ['same same'])
    const source = reply(root, 'second', ['same same'])
    const range = selection(source, 5, 9).cloneRange()
    const anchor = readNativeChatAnnotationAnchor(root, range)
    expect(anchor).toEqual({ messageId: 'second', quote: 'same', startOffset: 5 })
    if (!anchor) {
      throw new Error('Missing anchor')
    }
    const resolved = resolveNativeChatAnnotationRange(root, anchor)
    expect(resolved?.startContainer).toBe(source.firstChild?.firstChild)
    expect(resolved?.startOffset).toBe(5)
    expect(resolved?.toString()).toBe('same')
  })

  it('round trips a selection split across inline elements and trims with the correct offset', () => {
    const root = document.createElement('div')
    const source = reply(root, 'inline', ['  hello ', 'world  '])
    const range = document.createRange()
    range.selectNodeContents(source)
    const anchor = readNativeChatAnnotationAnchor(root, range)
    expect(anchor).toEqual({ messageId: 'inline', quote: 'hello world', startOffset: 2 })
    if (!anchor) {
      throw new Error('Missing anchor')
    }
    expect(resolveNativeChatAnnotationRange(root, anchor)?.toString()).toBe('hello world')
  })

  it('rejects cross-message ranges, user text, collapsed ranges and other roots', () => {
    const root = document.createElement('div')
    const first = reply(root, 'one', ['hello'])
    const second = reply(root, 'two', ['world'])
    const user = reply(root, 'user', ['my prompt'], false)
    const range = selection(first, 1, 4)
    const end = second.firstChild?.firstChild
    if (!end) {
      throw new Error('Missing text')
    }
    range.setEnd(end, 2)
    expect(readNativeChatAnnotationAnchor(root, range)).toBeNull()
    expect(readNativeChatAnnotationAnchor(root, selection(user, 0, 2))).toBeNull()
    expect(readNativeChatAnnotationAnchor(root, selection(first, 1, 1))).toBeNull()
    expect(
      readNativeChatAnnotationAnchor(document.createElement('div'), selection(first, 0, 3))
    ).toBeNull()
  })

  it('uses offsets across sources in a message, recovers shifted quotes in the same message, and never matches another message', () => {
    const root = document.createElement('div')
    const first = reply(root, 'original', ['prefix '])
    const second = document.createElement('p')
    second.dataset.nativeChatQuoteSource = ''
    second.append(document.createElement('span'))
    second.firstChild?.appendChild(document.createTextNode('target'))
    first.parentElement?.append(second)
    const anchor = readNativeChatAnnotationAnchor(root, selection(second, 0, 6))
    expect(anchor).toEqual({ messageId: 'original', quote: 'target', startOffset: 7 })
    if (!anchor) {
      throw new Error('Missing anchor')
    }
    expect(resolveNativeChatAnnotationRange(root, anchor)?.toString()).toBe('target')
    first.textContent = 'longer prefix '
    reply(root, 'other', ['prefix target'])
    const shifted = resolveNativeChatAnnotationRange(root, anchor)
    expect(shifted?.startContainer).toBe(second.firstChild?.firstChild)
    expect(shifted?.toString()).toBe('target')
    second.textContent = 'replaced'
    expect(resolveNativeChatAnnotationRange(root, anchor)).toBeNull()
    expect(resolveNativeChatAnnotationRange(root, { ...anchor, messageId: 'missing' })).toBeNull()
  })

  it('returns null after the saved occurrence changes even if the same words remain elsewhere', () => {
    const root = document.createElement('div')
    const source = reply(root, 'stale', ['target target'])
    const anchor = readNativeChatAnnotationAnchor(root, selection(source, 7, 13))
    if (!anchor) {
      throw new Error('Missing anchor')
    }
    source.textContent = 'target changed target'
    expect(resolveNativeChatAnnotationRange(root, anchor)).toBeNull()
  })

  it('captures triple-click ranges ending after unselectable timestamps or at the next reply start', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const source = reply(root, 'triple', ['  selected words  '])
    const timestamp = document.createElement('span')
    timestamp.style.userSelect = 'none'
    timestamp.textContent = '12:34'
    source.parentElement?.append(timestamp)
    const next = reply(root, 'next', ['another reply'])
    const range = document.createRange()
    range.selectNodeContents(root)
    const text = source.firstChild?.firstChild
    if (!text) {
      throw new Error('Missing text')
    }
    range.setStart(text, 0)
    range.setEnd(timestamp, 1)
    const anchor = { messageId: 'triple', quote: 'selected words', startOffset: 2 }
    expect(readNativeChatAnnotationAnchor(root, range)).toEqual(anchor)
    expect(resolveNativeChatAnnotationRange(root, anchor)?.toString()).toBe('selected words')
    const nextText = next.firstChild?.firstChild
    if (!nextText) {
      throw new Error('Missing next text')
    }
    range.setEnd(nextText, 0)
    expect(readNativeChatAnnotationAnchor(root, range)).toEqual(anchor)
    range.setEnd(nextText, 1)
    expect(readNativeChatAnnotationAnchor(root, range)).toBeNull()
  })

  it('reads the current browser selection when no range is passed', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const source = reply(root, 'browser-selection', ['select this'])
    window.getSelection()?.addRange(selection(source, 7, 11))
    expect(readNativeChatAnnotationAnchor(root)).toEqual({
      quote: 'this',
      messageId: 'browser-selection',
      startOffset: 7
    })
  })

  it('excludes secret-marked content from annotation quotes while still resolving the passage', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const source = reply(root, 'secret-reply', ['Before '])
    const secret = document.createElement('span')
    secret.dataset.nativeChatSecret = ''
    secret.className = 'select-none'
    secret.style.userSelect = 'none'
    secret.textContent = 'whsec_top_secret_token'
    const after = document.createElement('span')
    after.textContent = ' after'
    source.append(secret, after)

    const secretOnly = document.createRange()
    secretOnly.selectNodeContents(secret)
    expect(readNativeChatAnnotationAnchor(root, secretOnly)).toBeNull()

    const across = document.createRange()
    across.selectNodeContents(source)
    const anchor = readNativeChatAnnotationAnchor(root, across)
    expect(anchor).not.toBeNull()
    expect(anchor?.quote).toBe('Before after')
    expect(JSON.stringify(anchor)).not.toContain('whsec_top_secret_token')
    if (!anchor) {
      throw new Error('Missing anchor')
    }
    const resolved = resolveNativeChatAnnotationRange(root, anchor)
    expect(resolved).not.toBeNull()
    expect(resolved?.startContainer).toBe(source.firstChild?.firstChild)
    expect(resolved?.endContainer).toBe(after.firstChild)

    after.textContent = ' changed'
    expect(resolveNativeChatAnnotationRange(root, anchor)).toBeNull()
  })

  it('serializes formulas as TeX like Add to chat without breaking passage resolution', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const source = reply(root, 'math-reply', ['Solve '])
    const formula = document.createElement('span')
    formula.dataset.mathSource = '$x^2 + 1$'
    const mathml = document.createElement('span')
    mathml.className = 'katex-mathml'
    mathml.textContent = 'x^2 + 1'
    const visual = document.createElement('span')
    visual.className = 'katex-html'
    visual.setAttribute('aria-hidden', 'true')
    visual.textContent = 'x² + 1'
    formula.append(mathml, visual)
    const after = document.createElement('span')
    after.textContent = ' now'
    source.append(formula, after)

    const across = document.createRange()
    across.selectNodeContents(source)
    const anchor = readNativeChatAnnotationAnchor(root, across)
    expect(anchor?.quote).toBe('Solve $x^2 + 1$ now')
    if (!anchor) {
      throw new Error('Missing anchor')
    }
    const resolved = resolveNativeChatAnnotationRange(root, anchor)
    expect(resolved).not.toBeNull()

    const formulaOnly = document.createRange()
    formulaOnly.selectNodeContents(visual)
    const mathAnchor = readNativeChatAnnotationAnchor(root, formulaOnly)
    expect(mathAnchor?.quote).toBe('$x^2 + 1$')
    if (!mathAnchor) {
      throw new Error('Missing math anchor')
    }
    expect(resolveNativeChatAnnotationRange(root, mathAnchor)).not.toBeNull()

    formula.dataset.mathSource = '$y^2 + 1$'
    expect(resolveNativeChatAnnotationRange(root, mathAnchor)).toBeNull()
  })

  it('keeps annotation offsets stable when excluded or hidden UI content changes outside or inside the passage', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const row = document.createElement('div')
    row.dataset.nativeChatMessageId = 'dynamic-chrome'
    const source = document.createElement('div')
    source.dataset.nativeChatQuoteSource = ''
    const copyButton = document.createElement('button')
    copyButton.textContent = 'Copy'
    const hiddenLabel = document.createElement('span')
    hiddenLabel.className = 'sr-only'
    hiddenLabel.textContent = 'hidden note'
    const leadingSecret = document.createElement('span')
    leadingSecret.dataset.nativeChatSecret = ''
    leadingSecret.textContent = '••••'
    const passage = document.createElement('span')
    passage.textContent = 'Stable passage '
    const inlineSecret = document.createElement('span')
    inlineSecret.dataset.nativeChatSecret = ''
    inlineSecret.className = 'select-none'
    inlineSecret.textContent = '••••'
    const tail = document.createElement('span')
    tail.textContent = 'end.'
    source.append(copyButton, hiddenLabel, leadingSecret, passage, inlineSecret, tail)
    row.append(source)
    root.append(row)

    const range = document.createRange()
    range.setStart(passage.firstChild!, 0)
    range.setEnd(tail.firstChild!, 4)
    const anchor = readNativeChatAnnotationAnchor(root, range)
    expect(anchor).not.toBeNull()
    expect(anchor?.startOffset).toBe(0)
    expect(anchor?.quote).toBe('Stable passage end.')
    if (!anchor) {
      throw new Error('Missing anchor')
    }

    // Mutate excluded UI chrome and secrets both before and inside the passage.
    copyButton.textContent = 'Copied to clipboard!'
    hiddenLabel.textContent = 'expanded screen reader announcement'
    leadingSecret.textContent = 'whsec_revealed_very_long_leading_secret'
    inlineSecret.textContent = 'whsec_revealed_very_long_inline_secret'

    const resolved = resolveNativeChatAnnotationRange(root, anchor)
    expect(resolved).not.toBeNull()
    expect(resolved?.startContainer).toBe(passage.firstChild)
    expect(resolved?.endContainer).toBe(tail.firstChild)
  })

  it('keeps offsets identical across streamed and history paragraph boundaries and recovers drifted offsets (199 -> 201)', () => {
    const heading = 'Summary heading'
    const para1 = 'A'.repeat(184)
    const target = 'Annotate this sentence in the second paragraph.'

    const buildMultiParagraph = (withInterBlockNewlines: boolean) => {
      const root = document.createElement('div')
      document.body.append(root)
      const row = document.createElement('div')
      row.dataset.nativeChatAnnotationMessageId = 'reply-restart'
      const source = document.createElement('div')
      source.dataset.nativeChatQuoteSource = ''
      const h = document.createElement('h2')
      h.textContent = heading
      const p1 = document.createElement('p')
      p1.textContent = para1
      const p2 = document.createElement('p')
      p2.textContent = target
      source.append(h)
      if (withInterBlockNewlines) {
        source.append(document.createTextNode('\n'))
      }
      source.append(p1)
      if (withInterBlockNewlines) {
        source.append(document.createTextNode('\n'))
      }
      source.append(p2)
      row.append(source)
      root.append(row)
      return { root, p2 }
    }

    const streamed = buildMultiParagraph(false)
    const streamedRange = document.createRange()
    streamedRange.selectNodeContents(streamed.p2.firstChild!)
    const streamedAnchor = readNativeChatAnnotationAnchor(streamed.root, streamedRange)
    expect(streamedAnchor).toEqual({
      messageId: 'reply-restart',
      quote: target,
      startOffset: 199
    })

    const history = buildMultiParagraph(true)
    const historyRange = document.createRange()
    historyRange.selectNodeContents(history.p2.firstChild!)
    const historyAnchor = readNativeChatAnnotationAnchor(history.root, historyRange)
    expect(historyAnchor).toEqual(streamedAnchor)

    // Pre-fix persisted note with drifted offset (201 instead of 199) still resolves cleanly.
    const drifted = resolveNativeChatAnnotationRange(history.root, {
      messageId: 'reply-restart',
      quote: target,
      startOffset: 201
    })
    expect(drifted?.startContainer).toBe(history.p2.firstChild)
    expect(drifted?.toString()).toBe(target)
  })

  it('picks the duplicate quote occurrence closest to the stored offset and rejects exact ties', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const row = document.createElement('div')
    row.dataset.nativeChatMessageId = 'dup-reply'
    const source = document.createElement('div')
    source.dataset.nativeChatQuoteSource = ''
    const p1 = document.createElement('p')
    p1.textContent = `Repeated sentence here. ${'x'.repeat(175)}`
    const p2 = document.createElement('p')
    p2.textContent = 'Repeated sentence here.'
    source.append(p1, document.createTextNode('\n'), p2)
    row.append(source)
    root.append(row)

    // Paragraph 2 starts at 199; drifted stored startOffset 201 must pick paragraph 2, not paragraph 1.
    const resolved = resolveNativeChatAnnotationRange(root, {
      messageId: 'dup-reply',
      quote: 'Repeated sentence here.',
      startOffset: 201
    })
    expect(resolved?.startContainer).toBe(p2.firstChild)
    expect(resolved?.toString()).toBe('Repeated sentence here.')

    // Exact distance tie between two copies cannot be disambiguated.
    const tieRoot = document.createElement('div')
    reply(tieRoot, 'tie-reply', ['word      word'])
    expect(
      resolveNativeChatAnnotationRange(tieRoot, {
        messageId: 'tie-reply',
        quote: 'word',
        startOffset: 5
      })
    ).toBeNull()
  })

  it('resolves multi-paragraph quotes via whitespace-normalized fallback when internal paragraph whitespace differs', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const row = document.createElement('div')
    row.dataset.nativeChatMessageId = 'multi-para'
    const source = document.createElement('div')
    source.dataset.nativeChatQuoteSource = ''
    const p1 = document.createElement('p')
    p1.textContent = 'Intro prefix. End of first paragraph.'
    const p2 = document.createElement('p')
    p2.textContent = 'Start of second paragraph. Trailing text.'
    source.append(p1, document.createTextNode('\n'), p2)
    row.append(source)
    root.append(row)

    // Saved with single newline and drifted startOffset; DOM has <p> boundaries (\n\n when serialized).
    const resolved = resolveNativeChatAnnotationRange(root, {
      messageId: 'multi-para',
      quote: 'End of first paragraph.\nStart of second paragraph.',
      startOffset: 16
    })
    expect(resolved).not.toBeNull()
    expect(resolved?.startContainer).toBe(p1.firstChild)
    expect(resolved?.startOffset).toBe(14)
    expect(resolved?.endContainer).toBe(p2.firstChild)
    expect(resolved?.endOffset).toBe(26)

    // Also works when saved with \n\n and a stale endOffset that no longer matches exact length.
    const resolvedDouble = resolveNativeChatAnnotationRange(root, {
      messageId: 'multi-para',
      quote: 'End of first paragraph.\n\nStart of second paragraph.',
      startOffset: 16,
      endOffset: 68
    })
    expect(resolvedDouble?.startContainer).toBe(p1.firstChild)
    expect(resolvedDouble?.startOffset).toBe(14)
    expect(resolvedDouble?.endContainer).toBe(p2.firstChild)
    expect(resolvedDouble?.endOffset).toBe(26)
  })

  it('keeps a repeated passage after a fold at the same offset when the fold opens', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const source = reply(root, 'repeated', [])
    source.innerHTML = '<details><summary>S</summary><p>same</p></details><p>same</p>'
    const last = source.lastElementChild!.firstChild!
    const range = document.createRange()
    range.selectNodeContents(last)
    const anchor = readNativeChatAnnotationAnchor(root, range)!
    source.querySelector('details')!.setAttribute('open', '')
    expect(readNativeChatAnnotationAnchor(root, range)).toEqual(anchor)
    expect(resolveNativeChatAnnotationRange(root, anchor)?.startContainer).toBe(last)
  })

  it('does not move a saved quote out of a collapsed details body', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const source = reply(root, 'folded', [])
    source.innerHTML = '<p>target</p><details open><summary>S</summary><p>target</p></details>'
    const details = source.querySelector('details')!
    const text = details.querySelector('p')!.firstChild!
    const range = document.createRange()
    range.selectNodeContents(text)
    const anchor = readNativeChatAnnotationAnchor(root, range)!
    details.removeAttribute('open')
    expect(resolveNativeChatAnnotationRange(root, anchor)).toBeNull()
    expect(
      resolveNativeChatAnnotationRange(root, {
        messageId: 'folded',
        quote: 'target',
        startOffset: 7
      })
    ).toBeNull()
    details.insertAdjacentHTML('afterend', '<p>target</p>')
    expect(resolveNativeChatAnnotationRange(root, anchor)).toBeNull()
    details.setAttribute('open', '')
    expect(resolveNativeChatAnnotationRange(root, anchor)?.startContainer).toBe(text)
  })

  it('skips a concatenation across paragraphs at both the saved and nearest offsets', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const source = reply(root, 'paragraphs', [])
    source.innerHTML = `${'<p>x</p>\n'.repeat(4)}<p>foobar</p>\n<p>foo</p>\n<p>bar</p>`
    const original = source.querySelectorAll('p')[4]!.firstChild
    for (const startOffset of [8, 10]) {
      const range = resolveNativeChatAnnotationRange(root, {
        messageId: 'paragraphs',
        quote: 'foobar',
        startOffset
      })
      expect(range?.startContainer).toBe(original)
    }
  })

  it('recovers passages shifted by details toggle and rejects empty or whitespace-only quotes', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const row = document.createElement('div')
    row.dataset.nativeChatMessageId = 'details-reply'
    const source = document.createElement('div')
    source.dataset.nativeChatQuoteSource = ''
    const details = document.createElement('details')
    const summary = document.createElement('summary')
    summary.textContent = 'More info'
    const body = document.createElement('p')
    body.textContent =
      'Expanded details content that shifts everything after it by many characters.'
    details.append(summary, body)
    const conclusion = document.createElement('p')
    conclusion.textContent = 'Important conclusion.'
    source.append(details, conclusion)
    row.append(source)
    root.append(row)

    const range = document.createRange()
    range.selectNodeContents(conclusion.firstChild!)
    const anchor = readNativeChatAnnotationAnchor(root, range)
    expect(anchor).toEqual({
      messageId: 'details-reply',
      quote: 'Important conclusion.',
      startOffset: 9
    })
    if (!anchor) {
      throw new Error('Missing anchor')
    }

    details.setAttribute('open', '')
    const afterOpen = resolveNativeChatAnnotationRange(root, anchor)
    expect(afterOpen?.startContainer).toBe(conclusion.firstChild)
    expect(afterOpen?.toString()).toBe('Important conclusion.')

    const insideRange = document.createRange()
    insideRange.selectNodeContents(body.firstChild!)
    const insideAnchor = readNativeChatAnnotationAnchor(root, insideRange)
    expect(insideAnchor).not.toBeNull()
    details.removeAttribute('open')
    expect(resolveNativeChatAnnotationRange(root, insideAnchor!)).toBeNull()

    expect(
      resolveNativeChatAnnotationRange(root, {
        messageId: 'details-reply',
        quote: '   \n\t ',
        startOffset: 0
      })
    ).toBeNull()
  })
})
