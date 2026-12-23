// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Element } from 'hast'
import { createElement, type ComponentProps, type ReactNode } from 'react'
import CommentMarkdown from './CommentMarkdown'
import {
  DIRECTION_SAMPLE_CHARS,
  firstStrongTextDirection,
  RTL_LETTER_PATTERN
} from '../../../../shared/text/first-strong-text-direction'
import {
  detectMarkdownTextDirection,
  MarkdownList,
  MarkdownListItem,
  markdownNodeDirection,
  rehypeTaskCheckboxGap
} from './markdown-text-direction'

const el = (
  tagName: string,
  children: Element['children'],
  properties: Element['properties'] = {}
): Element => ({
  type: 'element',
  tagName,
  properties,
  children
})

const txt = (value: string): Element['children'][number] => ({ type: 'text', value })

afterEach(cleanup)

describe('markdown-text-direction', () => {
  it('detects RTL for Arabic, Hebrew, and Persian prose including mixed technical terms and paths', () => {
    expect(detectMarkdownTextDirection('افتح ملف index.html ثم أعد تشغيل Orca.')).toBe('rtl')
    expect(detectMarkdownTextDirection('React هو إطار عمل لبناء واجهات المستخدم.')).toBe('rtl')
    expect(
      detectMarkdownTextDirection('افتح https://github.com/stablyai/orca/issues/44278 الآن')
    ).toBe('rtl')
    expect(detectMarkdownTextDirection('ב-TypeScript זה עובד מצוין.')).toBe('rtl')
    expect(detectMarkdownTextDirection('سلام، لطفاً این فایل را بررسی کن.')).toBe('rtl')
  })

  it('detects LTR for English, paths, and English prose quoting short RTL words, and undefined for neutral text', () => {
    expect(detectMarkdownTextDirection('English paragraph stays left-to-right.')).toBe('ltr')
    expect(detectMarkdownTextDirection('In Hebrew, שלום means peace.')).toBe('ltr')
    expect(detectMarkdownTextDirection('/etc/hosts')).toBe('ltr')
    expect(detectMarkdownTextDirection('12345 — 67890')).toBeUndefined()
  })

  it('never classifies Arabic combining marks or other non-letters as RTL letters', () => {
    expect(firstStrongTextDirection('\u08F0Hello')).toBe('ltr')
    expect(detectMarkdownTextDirection('\u08D3\u08F0\u08FF')).toBeUndefined()
    expect(detectMarkdownTextDirection('\u08F0 hello')).toBe('ltr')
    expect(detectMarkdownTextDirection('\u08A0')).toBe('rtl')
    for (let cp = 0; cp <= 0xffff; cp++) {
      const ch = String.fromCodePoint(cp)
      if (RTL_LETTER_PATTERN.test(ch)) {
        expect(/\p{L}/u.test(ch)).toBe(true)
      }
    }
  })

  it('bounds markdownNodeDirection traversal by DIRECTION_SAMPLE_CHARS across <br> and element visits', () => {
    const manyBreaks = el('p', [
      ...Array.from({ length: DIRECTION_SAMPLE_CHARS }, () => el('br', [])),
      txt('مرحبا')
    ])
    expect(markdownNodeDirection(manyBreaks)).toBeUndefined()

    const manyEmptySpans = el('p', [
      ...Array.from({ length: DIRECTION_SAMPLE_CHARS }, () => el('span', [])),
      txt('مرحبا')
    ])
    expect(markdownNodeDirection(manyEmptySpans)).toBeUndefined()
  })

  it('ignores code, pre, math, and optionally nested lists when resolving HAST element direction', () => {
    const codeFirstArabic = el('p', [el('code', [txt('src/app.ts')]), txt(' هو الملف الرئيسي')])
    expect(markdownNodeDirection(codeFirstArabic)).toBe('rtl')

    const mathFirstHebrew = el('p', [
      el('span', [txt('x + y = z')], { className: ['katex'] }),
      txt(' הוא הביטוי')
    ])
    expect(markdownNodeDirection(mathFirstHebrew)).toBe('rtl')

    const rtlItemWithEnglishSublist = el('li', [
      txt('افتح الإعدادات'),
      el('ul', [el('li', [txt('Run pnpm test to verify everything passes')])])
    ])
    expect(markdownNodeDirection(rtlItemWithEnglishSublist, { skipNestedLists: true })).toBe('rtl')
  })

  const AR = 'React هو إطار عمل لبناء واجهات المستخدم.'
  const EN = [
    'Run pnpm test to verify everything passes',
    'Install dependencies before building the app',
    'Then open the pull request for review'
  ]
  const list = (first: string, rest = EN, marker = '- '): string =>
    [first, ...rest].map((line) => `${marker}${line}`).join('\n')

  type Props = Partial<ComponentProps<typeof CommentMarkdown>>
  const topItems = (root: HTMLElement): HTMLLIElement[] =>
    [...root.querySelectorAll('li')].filter((li) => !li.parentElement?.closest('li'))
  // A client render: streaming (`growing`) settles its block split with a state update during render.
  const renderItems = (content: string, props: Props = {}): HTMLLIElement[] =>
    topItems(render(createElement(CommentMarkdown, { content, ...props })).container)

  /** The item's isolated runs: direct <span dir> children, as `dir: text`. */
  const isolates = (li: HTMLLIElement, exact = false): string[] =>
    [...li.children]
      .filter((child) => child.tagName === 'SPAN' && child.hasAttribute('dir') && !child.className)
      .map(
        (run) => `${run.getAttribute('dir')}: ${exact ? run.textContent : run.textContent?.trim()}`
      )
  const directTags = (li: HTMLLIElement): string[] =>
    [...li.children].map((child) => child.tagName.toLowerCase())

  const expectListOwnsItems = (items: HTMLLIElement[]): void => {
    for (const li of items) {
      expect(li.hasAttribute('dir')).toBe(false)
      expect(li.className).not.toMatch(/bidi|text-(left|right)|before:/)
    }
  }

  it('isolates an opposite-direction tight item and leaves the <li> in the list direction', () => {
    const items = renderItems(list(AR, ['`pnpm test` يشغل جميع الاختبارات في المشروع.', ...EN]))
    expect(items.map((li) => isolates(li))).toEqual([
      [`rtl: ${AR}`],
      ['rtl: pnpm test يشغل جميع الاختبارات في المشروع.'],
      [],
      [],
      []
    ])
    expectListOwnsItems(items)

    const ordered = renderItems(
      [
        '1. افتح الإعدادات ثم اختر اللغة العربية من القائمة.',
        '2. مرحبا is the Arabic greeting used in many examples.',
        '3. أعد تشغيل التطبيق بعد الحفظ.'
      ].join('\n')
    )
    expect(ordered.map((li) => isolates(li))).toEqual([
      [],
      ['ltr: مرحبا is the Arabic greeting used in many examples.'],
      []
    ])
    expectListOwnsItems(ordered)
  })

  it('keeps the task checkbox and the space after it outside the isolate, in either list direction', () => {
    // fadeFrom 12 opens the fade window mid-item, on the first Arabic word.
    for (const props of [
      {},
      { growing: true, fadeFrom: 0 },
      { growing: true, fadeFrom: 12 }
    ] satisfies Props[]) {
      const [task] = renderItems(
        list(
          `[ ] ${AR}`,
          EN.map((line) => `[x] ${line}`)
        ),
        props
      )
      expect(task.firstChild?.nodeName).toBe('INPUT')
      expect(task.childNodes[1].textContent).toBe(' ')
      expect(isolates(task, true)).toEqual([`rtl: ${AR}`])
      expect(task.textContent).toBe(` ${AR}`)
    }
    const [, english] = renderItems(
      list('[ ] افتح الإعدادات ثم اختر اللغة العربية من القائمة.', [
        '[ ] مرحبا is the Arabic greeting used in many examples.',
        '[ ] أعد تشغيل التطبيق بعد الحفظ.'
      ])
    )
    expect(english.childNodes[1].textContent).toBe(' ')
    expect(isolates(english, true)).toEqual([
      'ltr: مرحبا is the Arabic greeting used in many examples.'
    ])
  })

  it('ends runs at line breaks and structural blocks, but keeps media in the reading-order run', () => {
    const [broken] = renderItems(list('React هو إطار عمل\n  لبناء واجهات المستخدم.'))
    expect(isolates(broken)).toEqual(['rtl: React هو إطار عمل', 'rtl: لبناء واجهات المستخدم.'])

    const [nested] = renderItems(list(`${AR}\n  - ${EN[0]}`, EN.slice(1)))
    expect(isolates(nested)).toEqual([`rtl: ${AR}`])
    expect(directTags(nested)).toContain('ul')

    const [details] = renderItems(
      list(`<details><summary>تفاصيل</summary>مزيد من المعلومات</details> ${AR}`)
    )
    expect(isolates(details)).toEqual([`rtl: ${AR}`])
    expect(directTags(details)[0]).toBe('details')

    // An untrusted compact image renders as an inline link; it keeps its place between the phrases.
    const [fallback] = renderItems(
      list('مرحبا ![شعار](https://example.com/logo.png) بالعالم في التطبيق')
    )
    expect(isolates(fallback)).toEqual(['rtl: مرحبا شعار بالعالم في التطبيق'])

    const linked = '[**![شعار](https://example.com/logo.png)**](https://example.com/docs)'
    for (const props of [{}, { onLinkClick: () => {} }] satisfies Props[]) {
      const [nestedImage] = renderItems(list(`${linked} ${AR}`), { variant: 'document', ...props })
      expect(isolates(nestedImage)).toEqual([`rtl: ${AR}`])
      expect(nestedImage.querySelector('span[dir] > a strong img')).not.toBeNull()
    }

    const [blockImage] = renderItems(list(`![شعار](https://example.com/logo.png) ${AR}`), {
      variant: 'document'
    })
    expect(isolates(blockImage)).toEqual([`rtl: ${AR}`])
    expect(blockImage.querySelector('span[dir] > button img')).not.toBeNull()
  })

  it('leaves a loose item to its directed paragraph, also while streaming words fade in', () => {
    for (const props of [{}, { growing: true, fadeFrom: 0 }] satisfies Props[]) {
      const items = renderItems(list(AR).replaceAll('\n', '\n\n'), {
        variant: 'document',
        ...props
      })
      expect(items.map((li) => isolates(li))).toEqual([[], [], [], []])
      expect(
        items.map((li) =>
          [...li.children].find((child) => child.tagName === 'P')?.getAttribute('dir')
        )
      ).toEqual(['rtl', 'ltr', 'ltr', 'ltr'])
    }
  })

  it('keeps streamed words mounted when a later sibling flips the list direction', () => {
    const arabic = '- مرحبا بالعالم في هذا التطبيق الجديد'
    const view = render(
      createElement(CommentMarkdown, { content: arabic, growing: true, fadeFrom: 0 })
    )
    const [before] = topItems(view.container)
    const word = before.querySelector('[data-word]')
    expect(word).not.toBeNull()
    expect(isolates(before)).toEqual([])

    view.rerender(
      createElement(CommentMarkdown, { content: list(arabic.slice(2)), growing: true, fadeFrom: 0 })
    )
    const [after] = topItems(view.container)
    expect(isolates(after)).toEqual(['rtl: مرحبا بالعالم في هذا التطبيق الجديد'])
    expect(after.querySelector('[data-word]')).toBe(word)
  })

  it('keeps prose after display math in the same run before and after the typesetter loads', async () => {
    const trailing = 'هو الناتج النهائي للمعادلة.'
    const fence = ['```math', 'x + y = z', '```'].map((line) => `  ${line}`).join('\n')
    const view = render(
      createElement(CommentMarkdown, {
        content: list(`${AR}\n${fence}\n  ${trailing}`),
        math: true
      })
    )
    const runOf = (li: HTMLLIElement) =>
      [...li.children].find(
        (child) => child.tagName === 'SPAN' && child.textContent?.endsWith(trailing)
      )
    const [before] = topItems(view.container)
    expect(before.querySelector('.katex')).toBeNull()
    const run = runOf(before)
    expect(run).toBeDefined()

    // The typesetter is a lazy import; a busy worker can take over a second to load it.
    await waitFor(() => expect(view.container.querySelector('.katex')).not.toBeNull(), {
      timeout: 10_000
    })
    const [after] = topItems(view.container)
    expect(isolates(after)).toEqual([`rtl: ${AR}`, `rtl: ${trailing}`])
    expect(runOf(after)).toBe(run)
  })

  const renderItem = (item: Element, children: ReactNode[]): HTMLLIElement => {
    const listNode = el('ul', [item, ...EN.map((line) => el('li', [txt(line)]))])
    const { container } = render(
      createElement(
        MarkdownList,
        { tag: 'ul', node: listNode, className: '' },
        createElement(MarkdownListItem, { node: item, className: '' }, ...children)
      )
    )
    return topItems(container)[0]
  }

  it('keeps display math outside the run, and renders children as given when they do not match the tree', () => {
    const math = el('span', [txt('x + y = z')], { className: ['block', 'katex-display'] })
    const prose = 'هو الناتج النهائي للمعادلة في React.'
    const withMath = renderItem(el('li', [math, txt(prose)]), [
      createElement('span', { key: 'math', className: 'block' }, 'x + y = z'),
      prose
    ])
    expect(directTags(withMath)[0]).toBe('span')
    expect(withMath.firstElementChild?.className).toBe('block')
    expect(isolates(withMath)).toEqual([`rtl: ${prose}`])

    const mismatched = renderItem(
      el('li', [txt('مرحبا '), el('em', [txt('بالعالم')]), txt(' في التطبيق')]),
      ['مرحبا بالعالم في التطبيق']
    )
    expect(mismatched.children).toHaveLength(0)
    expect(mismatched.textContent).toBe('مرحبا بالعالم في التطبيق')
  })

  it('splits the gap after every list item checkbox, positioned only when it stays on one line', () => {
    const at = (offset: number) => ({ line: 1, column: offset + 1, offset })
    const checkbox = (): Element => el('input', [], { type: 'checkbox' })
    const item = el('li', [
      el('input', [], { type: 'text' }),
      txt(' typed'),
      checkbox(),
      { type: 'text', value: ' done', position: { start: at(20), end: at(25) } },
      checkbox(),
      txt('\n  next')
    ])
    const loose = el('p', [checkbox(), txt(' loose')])
    const fencedItem = el('li', [checkbox(), txt(' code')])
    rehypeTaskCheckboxGap()({ type: 'root', children: [item, loose, el('pre', [fencedItem])] })
    expect(
      item.children.map((child) =>
        child.type === 'text'
          ? [child.value, child.position?.start.offset, child.position?.end.offset]
          : child.type === 'element' && child.properties.type
      )
    ).toEqual([
      'text',
      [' typed', undefined, undefined],
      'checkbox',
      [' ', 20, 21],
      ['done', 21, 25],
      'checkbox',
      ['\n  ', undefined, undefined],
      ['next', undefined, undefined]
    ])
    expect(loose.children).toHaveLength(2)
    expect(fencedItem.children).toHaveLength(2)
  })
})
