// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Element } from 'hast'
import { createElement } from 'react'
import CommentMarkdown from './CommentMarkdown'
import type { ComponentProps } from 'react'
import { detectMarkdownTextDirection, markdownNodeDirection } from './markdown-text-direction'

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

  const renderItems = (
    content: string,
    props: Partial<ComponentProps<typeof CommentMarkdown>> = {}
  ): HTMLLIElement[] => {
    // A client render: streaming (`growing`) settles its block split with a state update during render.
    const { container } = render(createElement(CommentMarkdown, { content, ...props }))
    return [...container.querySelectorAll('li')].filter((li) => !li.parentElement?.closest('li'))
  }

  // Direct children of an <li>: `tag[dir]: text` for directed elements, bare text for undirected text.
  const shape = (li: HTMLLIElement): string[] =>
    [...li.childNodes].flatMap((child) => {
      const text = child.textContent?.trim() ?? ''
      if (!(child instanceof HTMLElement)) {
        return text ? [`text: ${text}`] : []
      }
      const tag = child.tagName.toLowerCase()
      if (child.dir) {
        return [`${tag}[${child.dir}]: ${text}`]
      }
      return text || ['input', 'img', 'br'].includes(tag) ? [tag] : []
    })

  const expectListOwnsItems = (items: HTMLLIElement[]): void => {
    for (const li of items) {
      expect(li.hasAttribute('dir')).toBe(false)
      expect(li.className).not.toMatch(/bidi|text-(left|right)|before:/)
    }
  }

  it('isolates an opposite-direction tight item in its own direction, inside the list-direction <li>', () => {
    const items = renderItems(
      [
        `- ${AR}`,
        '- `pnpm test` يشغل جميع الاختبارات في المشروع.',
        ...EN.map((line) => `- ${line}`)
      ].join('\n')
    )
    expect(items.map(shape)).toEqual([
      [`span[rtl]: ${AR}`],
      ['span[rtl]: pnpm test يشغل جميع الاختبارات في المشروع.'],
      ...EN.map((line) => [`text: ${line}`])
    ])
    expectListOwnsItems(items)

    const ordered = renderItems(
      [
        '1. افتح الإعدادات ثم اختر اللغة العربية من القائمة.',
        '2. مرحبا is the Arabic greeting used in many examples.',
        '3. أعد تشغيل التطبيق بعد الحفظ.'
      ].join('\n')
    )
    expect(ordered.map(shape)).toEqual([
      ['text: افتح الإعدادات ثم اختر اللغة العربية من القائمة.'],
      ['span[ltr]: مرحبا is the Arabic greeting used in many examples.'],
      ['text: أعد تشغيل التطبيق بعد الحفظ.']
    ])
    expectListOwnsItems(ordered)
  })

  it('keeps the checkbox, line breaks, and leading blocks outside the isolated runs', () => {
    const [task] = renderItems([`- [ ] ${AR}`, ...EN.map((line) => `- [x] ${line}`)].join('\n'))
    expect(shape(task)).toEqual(['input', `span[rtl]: ${AR}`])

    const [broken] = renderItems(
      [`- React هو إطار عمل`, '  لبناء واجهات المستخدم.', ...EN.map((line) => `- ${line}`)].join(
        '\n'
      )
    )
    expect(shape(broken)).toEqual([
      'span[rtl]: React هو إطار عمل',
      'br',
      'span[rtl]: لبناء واجهات المستخدم.'
    ])

    const [nested] = renderItems(
      [`- ${AR}`, `  - ${EN[0]}`, ...EN.slice(1).map((line) => `- ${line}`)].join('\n')
    )
    expect(shape(nested)).toEqual([`span[rtl]: ${AR}`, `ul[ltr]: ${EN[0]}`])

    const [imageFirst] = renderItems(
      [`- ![شعار](https://example.com/logo.png) ${AR}`, ...EN.map((line) => `- ${line}`)].join(
        '\n'
      ),
      { variant: 'document', onLinkClick: () => {} }
    )
    expect(shape(imageFirst)).toEqual(['img', `span[rtl]: ${AR}`])

    const [detailsFirst] = renderItems(
      [
        `- <details><summary>تفاصيل</summary>مزيد من المعلومات</details> ${AR}`,
        ...EN.map((line) => `- ${line}`)
      ].join('\n')
    )
    expect(shape(detailsFirst)).toEqual(['details', `span[rtl]: ${AR}`])
  })

  it('leaves a loose item to its directed paragraph, also while streaming words fade in', () => {
    const loose = [`- ${AR}`, ...EN.map((line) => `- ${line}`)].join('\n\n')
    const looseShapes = [[`p[rtl]: ${AR}`], ...EN.map((line) => [`p[ltr]: ${line}`])]
    expect(renderItems(loose, { variant: 'document' }).map(shape)).toEqual(looseShapes)
    expect(
      renderItems(loose, { variant: 'document', growing: true, fadeFrom: 0 }).map(shape)
    ).toEqual(looseShapes)

    const tight = [`- ${AR}`, ...EN.map((line) => `- ${line}`)].join('\n')
    expect(renderItems(tight, { growing: true, fadeFrom: 0 }).map(shape)[0]).toEqual([
      `span[rtl]: ${AR}`
    ])
  })
})
