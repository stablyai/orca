import { describe, expect, it } from 'vitest'
import type { Element } from 'hast'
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
})
