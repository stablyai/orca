import type { Root } from 'hast'
import { toHtml } from 'hast-util-to-html'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { detectTextDirection, ltrRunRanges } from '../../../../shared/text-direction/text-direction'
import { rehypeTextDirection } from './rehype-text-direction'

function render(markdown: string): string {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype)
    .use(rehypeTextDirection)
  return toHtml(processor.runSync(processor.parse(markdown)))
}

function runs(text: string): string[] {
  return ltrRunRanges(text).map(([start, end]) => text.slice(start, end))
}

describe('detectTextDirection', () => {
  it('lets the majority of words decide, not the first strong letter', () => {
    expect(detectTextDirection('React یک کتابخانه برای ساخت رابط است')).toBe('rtl')
    expect(detectTextDirection('The word سلام means hello')).toBe('ltr')
    expect(detectTextDirection('OK باشه')).toBe('ltr')
    expect(detectTextDirection('سلام OK')).toBe('rtl')
    expect(detectTextDirection('123 ... ~/.orca/')).toBe('ltr')
    expect(detectTextDirection('123 — 456')).toBeNull()
    expect(detectTextDirection('۱۲۳ OK')).toBe('ltr')
    expect(detectTextDirection('۱۲۳ — ۴۵۶')).toBeNull()
  })
})

describe('ltrRunRanges', () => {
  it('trims a long punctuation run in linear time', () => {
    const start = Date.now()
    expect(runs(`a${'.'.repeat(200000)}b`)).toHaveLength(1)
    expect(Date.now() - start).toBeLessThan(1000)
  })

  it('keeps multi-word runs whole and leaves sentence punctuation outside', () => {
    expect(runs('دستور pnpm install --frozen را اجرا کن.')).toEqual(['pnpm install --frozen'])
    expect(runs('فایل (~/.orca/config.json) را ببین')).toEqual(['~/.orca/config.json'])
    expect(runs('نسخه Node.js 22.')).toEqual(['Node.js 22'])
    expect(runs('سلام ۱۲۳ دنیا')).toEqual([])
    expect(runs('تابع foo() را اجرا کن')).toEqual(['foo()'])
    expect(runs('تابع (bar(x)). را ببین')).toEqual(['bar(x)'])
  })
})

describe('rehypeTextDirection', () => {
  it('directs each block by its own words and keeps code left to right', () => {
    const html = render(
      [
        '# راهنمای Orca',
        '',
        'This is English.',
        '',
        '- مورد اول با `npm test`',
        '- second item',
        '',
        '```ts',
        'const x = 1',
        '```'
      ].join('\n')
    )
    expect(html).toContain(
      '<h1 dir="rtl">راهنمای <span dir="ltr" data-bidi-run="">Orca</span></h1>'
    )
    expect(html).toContain('<p dir="ltr">This is English.</p>')
    expect(html).toContain('<li dir="rtl">مورد اول با <code dir="ltr">npm test</code></li>')
    expect(html).toContain('<li dir="ltr">second item</li>')
    // A word split by formatting votes once.
    expect(render('سلام دنیا a**b** c**d**')).toMatch(/^<p dir="rtl">/)
    // Raw HTML `<br>` has no newline text node after it, unlike a markdown hard break.
    const rawBreak: Root = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'p',
          properties: {},
          children: [
            { type: 'text', value: 'Hello' },
            { type: 'element', tagName: 'br', properties: {}, children: [] },
            { type: 'text', value: 'سلام دنیا امروز' }
          ]
        }
      ]
    }
    unified().use(rehypeTextDirection).runSync(rawBreak)
    expect(toHtml(rawBreak)).toMatch(/^<p dir="rtl">/)
    expect(html).toContain('<pre dir="ltr"><code class="language-ts">')
  })

  it('isolates Latin runs inside right-to-left text, including formatted ones', () => {
    const html = render('فایل ~/.orca/config را با **VS Code** باز کن.')
    expect(html).toBe(
      '<p dir="rtl">فایل <span dir="ltr" data-bidi-run="">~/.orca/config</span> را با <strong><span dir="ltr" data-bidi-run="">VS Code</span></strong> باز کن.</p>'
    )
  })

  it('decides a list item without its nested list and keeps an authored dir', () => {
    const html = render('- English parent\n  - فرزند فارسی')
    expect(html).toContain('<li dir="ltr">English parent')
    expect(html).toContain('<li dir="rtl">فرزند فارسی</li>')

    const tree: Root = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'p',
          properties: { dir: 'ltr' },
          children: [{ type: 'text', value: 'سلام دنیا' }]
        }
      ]
    }
    rehypeTextDirection()(tree)
    expect(toHtml(tree)).toBe('<p dir="ltr">سلام دنیا</p>')
  })

  it('keeps a bracket with its run across formatting, in link labels, and on huge blocks', () => {
    expect(render('سلام foo(**bar**) را ببین')).toBe(
      '<p dir="rtl">سلام <span dir="ltr" data-bidi-run="">foo(</span><strong><span dir="ltr" data-bidi-run="">bar</span></strong><span dir="ltr" data-bidi-run="">)</span> را ببین</p>'
    )
    expect(render('[فایل ~/.orca را](https://x.test) باز کن')).toContain(
      '<a href="https://x.test" dir="rtl">فایل <span dir="ltr" data-bidi-run="">~/.orca</span> را</a>'
    )
    const huge = render(`${'سلام a '.repeat(100000)}سلام`)
    expect(huge.startsWith('<p dir="rtl">')).toBe(true)
  })
})
