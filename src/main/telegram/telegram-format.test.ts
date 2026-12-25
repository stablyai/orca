import { describe, expect, it } from 'vitest'
import {
  buildReplyDocumentSummary,
  chunkTelegramHtml,
  escapeTelegramHtml,
  markdownToTelegramHtml,
  shouldAttachReplyDocument,
  stripTelegramHtml,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'

describe('telegram-format', () => {
  it('keeps prose after a tilde-fenced block in the reply document caption', () => {
    const markdown = [
      'Summary before.',
      '',
      '~~~sh',
      'echo sample\n'.repeat(12),
      '~~~',
      '',
      'Next: check results.'
    ].join('\n')
    expect(buildReplyDocumentSummary(markdown, 80)).toBe(
      'Summary before. [code block] Next: check results.'
    )
  })

  it('escapes HTML, formats inline markdown, rejects unsafe URL schemes, and converts tables into phone cards', () => {
    expect(escapeTelegramHtml('<script>&"test"</script>')).toBe(
      '&lt;script&gt;&amp;"test"&lt;/script&gt;'
    )

    const md = [
      '## Deploy Status',
      '',
      'Check **staging** with `pnpm test` and [docs](https://example.com/a?x=1&y=2).',
      'Skip [bad](javascript:alert(1)).',
      '',
      '| Service | State | Latency |',
      '| --- | --- | --- |',
      '| API | Healthy | 42ms |',
      '| Worker | Degraded | 310ms |',
      '',
      '> Queued jobs are draining.',
      '',
      '```ts',
      'const ok = a < b && c > d',
      '```'
    ].join('\n')

    const html = markdownToTelegramHtml(md)
    expect(html).toContain('<b>Deploy Status</b>')
    expect(html).toContain('<b>staging</b>')
    expect(html).toContain('<code>pnpm test</code>')
    expect(html).toContain('<a href="https://example.com/a?x=1&amp;y=2">docs</a>')
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain('Skip bad.')
    expect(html).toContain('• <b>API</b>\n  State: Healthy\n  Latency: 42ms')
    expect(html).toContain('• <b>Worker</b>\n  State: Degraded\n  Latency: 310ms')
    expect(html).toContain('<blockquote>Queued jobs are draining.</blockquote>')
    expect(html).toContain(
      '<pre><code class="language-ts">const ok = a &lt; b &amp;&amp; c &gt; d</code></pre>'
    )
    expect(stripTelegramHtml(html)).toContain('const ok = a < b && c > d')
  })

  it('renders + bullet lists like the other CommonMark markers', () => {
    expect(markdownToTelegramHtml('+ one\n+ two\n  + nested')).toBe('• one\n• two\n  • nested')
    // A leading plus that is not a list marker stays literal.
    expect(markdownToTelegramHtml('+1 50% done')).toBe('+1 50% done')
  })

  it('keeps emphasis delimiters that do not touch text literal', () => {
    const literal = '2 * 3 * 4, *.ts and *.tsx, 2 ** 3 ** 2, a ~~ b ~~ c, _ and _'
    expect(markdownToTelegramHtml(literal)).toBe(literal)
    expect(markdownToTelegramHtml('w * h, *w* is **the width**, ~~not~~ _height_')).toBe(
      'w * h, <i>w</i> is <b>the width</b>, <s>not</s> <i>height</i>'
    )
    expect(markdownToTelegramHtml('**** a**')).toBe('**** a**')
    expect(markdownToTelegramHtml('***bold italic***')).toBe('<i><b>bold italic</b></i>')
  })

  it('keeps unspaced globs and exponents literal', () => {
    const literal =
      'Rename src/**/*.test.ts to e2e/**/*.spec.ts, src/**.ts and lib/**.tsx, 2**3 = 8 and 2**4 = 16'
    expect(markdownToTelegramHtml(literal)).toBe(literal)
    expect(markdownToTelegramHtml('**src/**/x** and **1**st, x**2, **https://x.com/**.')).toBe(
      '<b>src/**/x</b> and <b>1</b>st, x**2, <b>https://x.com/</b>.'
    )
  })

  it('splits long HTML under 4,096 chars and balances open <pre><code> tags across chunks', () => {
    const codeLines = Array.from({ length: 120 }, (_, i) => `line_${i} = "value_${i}_abcdef"`).join(
      '\n'
    )
    const html = markdownToTelegramHtml(`Intro\n\n\`\`\`ts\n${codeLines}\n\`\`\`\n\nDone.`)

    const chunks = chunkTelegramHtml(html, 900)
    expect(chunks.length).toBeGreaterThan(2)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(900)
      const preOpen = (chunk.match(/<pre>/g) ?? []).length
      const preClose = (chunk.match(/<\/pre>/g) ?? []).length
      const codeOpen = (chunk.match(/<code\b[^>]*>/g) ?? []).length
      const codeClose = (chunk.match(/<\/code>/g) ?? []).length
      expect(preOpen).toBe(preClose)
      expect(codeOpen).toBe(codeClose)
    }
    expect(
      chunkTelegramHtml(html, TELEGRAM_MAX_MESSAGE_CHARS).every(
        (c) => c.length <= TELEGRAM_MAX_MESSAGE_CHARS
      )
    ).toBe(true)
  })

  it('converts a table whose delimiter cells have fewer than three hyphens (GFM spec example)', () => {
    expect(markdownToTelegramHtml('| abc | defghi |\n:-: | -----------:\nbar | baz')).toBe(
      '• <b>bar</b>\n  defghi: baz'
    )
  })

  it('preserves an escaped pipe at the end of a table row', () => {
    expect(
      markdownToTelegramHtml(
        'Topic | Explanation\n--- | ---\nMarkdown table | Start a row with \\|'
      )
    ).toBe('• <b>Markdown table</b>\n  Explanation: Start a row with |')
  })

  it('formats Markdown in table headers', () => {
    expect(
      markdownToTelegramHtml(
        '| **Check** | **Result** | `exit` | [Log](https://example.com/log) | a < b |\n|---|---|---|---|---|\n| Build | passed | 0 | clean | yes |'
      )
    ).toBe(
      '• <b>Build</b>\n  <b>Result</b>: passed\n  <code>exit</code>: 0\n  <a href="https://example.com/log">Log</a>: clean\n  a &lt; b: yes'
    )
  })

  it('breaks the line at <br> in table cells and text, but not in code', () => {
    expect(
      markdownToTelegramHtml(
        '| Step | Notes<br>(short) |\n|---|---|\n| Build | • **lint**<br>• types <br/> • `<br>` |'
      )
    ).toBe('• <b>Build</b>\n  Notes (short): • <b>lint</b>\n  • types\n  • <code>&lt;br&gt;</code>')
    expect(markdownToTelegramHtml('*one*<BR />**two<br>three** \\<br>')).toBe(
      '<i>one</i>\n<b>two\nthree</b> \\&lt;br&gt;'
    )
    expect(markdownToTelegramHtml('```html\na<br>b\n```')).toBe(
      '<pre><code class="language-html">a&lt;br&gt;b</code></pre>'
    )
  })

  it('keeps a header-only table and a delimiter row with a different cell count as text', () => {
    expect(markdownToTelegramHtml('| **a** | b |\n|-|-|\n\nnext')).toBe(
      '| <b>a</b> | b |\n|-|-|\n\nnext'
    )
    expect(markdownToTelegramHtml('| a | b |\n|-|-|-|\n| 1 | 2 |')).toBe(
      '| a | b |\n|-|-|-|\n| 1 | 2 |'
    )
    expect(chunkTelegramHtml(markdownToTelegramHtml('| a | b |\n|-|-|'))).toEqual([
      '| a | b |\n|-|-|'
    ])
  })

  it('keeps escaped table pipes, non-closing fence lines, and code inside link destinations literal', () => {
    const table = markdownToTelegramHtml('| Pattern | State |\n| --- | --- |\n| `a\\|b` | OK |')
    expect(table).toBe('• <b><code>a|b</code></b>\n  State: OK')

    const fenced = markdownToTelegramHtml('```\none\n```not-a-close\ntwo\n```\n**after**')
    expect(fenced).toBe('<pre><code>one\n```not-a-close\ntwo</code></pre>\n<b>after</b>')

    expect(markdownToTelegramHtml('[x](https://example.com/`a`)')).not.toContain('href=')
  })

  it('parses CommonMark code fences without swallowing prose on inline backticks or rich info strings', () => {
    expect(markdownToTelegramHtml('``` foo ```\n\n**Next step:** run tests')).toBe(
      '<code>foo</code>\n\n<b>Next step:</b> run tests'
    )
    expect(markdownToTelegramHtml('```c#\nConsole.WriteLine("hi");\n```\n\n**Done.**')).toBe(
      '<pre><code class="language-c#">Console.WriteLine("hi");</code></pre>\n\n<b>Done.</b>'
    )
    expect(
      markdownToTelegramHtml('```ts:src/app.ts\nexport const ok = true\n```\n\n**Done.**')
    ).toBe('<pre><code class="language-ts">export const ok = true</code></pre>\n\n<b>Done.</b>')
    expect(markdownToTelegramHtml('```jsx{1-3}\n<App />\n```\n\n**Done.**')).toBe(
      '<pre><code class="language-jsx">&lt;App /&gt;</code></pre>\n\n<b>Done.</b>'
    )
    expect(markdownToTelegramHtml('```js title=`a.js`\nconst a = 1\n```\n\n**Done.**')).toBe(
      '<pre><code class="language-js">const a = 1</code></pre>\n\n<b>Done.</b>'
    )
    expect(markdownToTelegramHtml('``` ts\nconst x = 1\n```')).toBe(
      '<pre><code class="language-ts">const x = 1</code></pre>'
    )
    expect(markdownToTelegramHtml('```{r}\nx <- 1\n```\n\n**Done.**')).toBe(
      '<pre><code>x &lt;- 1</code></pre>\n\n<b>Done.</b>'
    )
    expect(
      markdownToTelegramHtml('````markdown\n```ts\nconst x = 1\n```\n````\n\n**After.**')
    ).toBe(
      '<pre><code class="language-markdown">```ts\nconst x = 1\n```</code></pre>\n\n<b>After.</b>'
    )
    expect(markdownToTelegramHtml('~~~markdown\n```ts\nconst x = 1\n```\n~~~~\n\n**After.**')).toBe(
      '<pre><code class="language-markdown">```ts\nconst x = 1\n```</code></pre>\n\n<b>After.</b>'
    )
  })

  it('removes the list indentation from a code block nested in a list item', () => {
    expect(
      markdownToTelegramHtml('1. Add the helper:\n   ```py\n   def f():\n       return 1\n   ```')
    ).toBe('1. Add the helper:\n<pre><code class="language-py">def f():\n    return 1</code></pre>')
  })

  it('parses multi-backtick inline code spans per CommonMark rules', () => {
    expect(markdownToTelegramHtml('Use `` `foo` `` or ``a`b`` here')).toBe(
      'Use <code>`foo`</code> or <code>a`b</code> here'
    )
    expect(markdownToTelegramHtml('Wrap in ```code``` here')).toBe('Wrap in <code>code</code> here')
    expect(markdownToTelegramHtml('Spaces: `` ` `` and ``  `` and ``  a  ``')).toBe(
      'Spaces: <code>`</code> and <code>  </code> and <code> a </code>'
    )
    expect(markdownToTelegramHtml('`foo``bar``')).toBe('`foo<code>bar</code>')
    expect(markdownToTelegramHtml('``open `a`')).toBe('``open <code>a</code>')
    expect(markdownToTelegramHtml('`a `` b`')).toBe('<code>a `` b</code>')
    expect(markdownToTelegramHtml('[run `` `cmd` ``](https://example.com)')).toBe(
      '<a href="https://example.com">run `cmd`</a>'
    )
  })

  it('writes code in a link label as plain text, since Telegram drops a link around code', () => {
    expect(
      markdownToTelegramHtml(
        '`npm test` in [`a<b>_c_.ts`](https://a.example/1), [**`d&e`**](https://a.example/2)'
      )
    ).toBe(
      '<code>npm test</code> in <a href="https://a.example/1">a&lt;b&gt;_c_.ts</a>, <a href="https://a.example/2"><b>d&amp;e</b></a>'
    )
    expect(
      markdownToTelegramHtml('| File |  |\n|---|---|\n| [`a.ts`](https://a.example/a) | `ok` |')
    ).toBe('• <b><a href="https://a.example/a">a.ts</a></b>\n  <code>ok</code>')
    expect(markdownToTelegramHtml('[`secret.txt`](file:///tmp/secret.txt)')).toBe(
      '<code>secret.txt</code>'
    )
  })

  it('keeps balanced and escaped parentheses in link destinations', () => {
    expect(
      markdownToTelegramHtml('[f](https://en.wikipedia.org/wiki/Function_(mathematics)).')
    ).toBe('<a href="https://en.wikipedia.org/wiki/Function_(mathematics)">f</a>.')
    expect(markdownToTelegramHtml('[x](https://a.example/b\\(c)')).toBe(
      '<a href="https://a.example/b(c">x</a>'
    )
    expect(markdownToTelegramHtml('[x](https://a.example/(b) more')).toBe(
      '[x](https://a.example/(b) more'
    )
    expect(markdownToTelegramHtml('[d](<https://a.example/(b)>)')).toBe(
      '<a href="https://a.example/(b)">d</a>'
    )
    expect(markdownToTelegramHtml('[cfg](C:\\Users\\me\\.config)')).toBe('cfg')
    expect(markdownToTelegramHtml('[see [docs](https://a.example/d)')).toBe(
      '[see <a href="https://a.example/d">docs</a>'
    )
    expect(markdownToTelegramHtml('[a\\[b](https://a.example)')).toBe(
      '<a href="https://a.example">a\\[b</a>'
    )
    expect(markdownToTelegramHtml('[log](C:\\logs\\(old)\\a.txt)')).toBe('log\\a.txt)')
    expect(markdownToTelegramHtml('[log](C:\\logs\\(old\\)\\a.txt)')).toBe('log')
    expect(markdownToTelegramHtml('[d](<https://a.example/a(b>)')).toBe(
      '<a href="https://a.example/a(b">d</a>'
    )
    expect(markdownToTelegramHtml('[report](</Users/x/My Documents/report.pdf>)')).toBe('report')
    expect(markdownToTelegramHtml('[x](<https://a.example/a\nb>)')).not.toContain('href=')
    expect(markdownToTelegramHtml('[x](<https://a.example/`a`>)')).not.toContain('href=')
  })

  it('never cuts a surrogate pair or an opening tag when chunking', () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    const emoji = chunkTelegramHtml(`x${'😀'.repeat(2050)}`)
    expect(emoji.length).toBeGreaterThan(1)
    expect(emoji.some((chunk) => lone.test(chunk))).toBe(false)
    expect(emoji.join('')).toBe(`x${'😀'.repeat(2050)}`)

    const codeLine = `${'c'.repeat(1000)}  `
    const code = chunkTelegramHtml(`<pre><code>${Array(6).fill(codeLine).join('\n')}</code></pre>`)
    expect(code.length).toBeGreaterThan(1)
    expect(code[0]!.endsWith('  </code></pre>')).toBe(true)
    expect(buildReplyDocumentSummary(`${'a'.repeat(598)}😀b`)).toBe(`${'a'.repeat(598)}…`)

    const tagFirst = chunkTelegramHtml(`<a href="https://example.com/${'a'.repeat(4100)}">x</a>`)
    expect(tagFirst.some((chunk) => chunk.includes('<') || chunk.includes('href'))).toBe(false)
    const plain = chunkTelegramHtml(
      `${'😀'.repeat(2500)}<a href="https://e.com/${'a'.repeat(4100)}">x</a>`
    )
    expect(plain.some((chunk) => lone.test(chunk) || chunk.length > 4096)).toBe(false)
  })

  it('terminates on a long link and keeps every chunk within maxChars', () => {
    const longUrl = `https://example.com/${'a'.repeat(3960)}`
    const html = markdownToTelegramHtml(`[ ${'y'.repeat(600)}](${longUrl})`)
    const chunks = chunkTelegramHtml(html, TELEGRAM_MAX_MESSAGE_CHARS)
    expect(chunks.length).toBeGreaterThan(0)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_CHARS)
    }

    const tinyChunks = chunkTelegramHtml(`<b>${'z'.repeat(500)}</b>`, 80)
    expect(tinyChunks.length).toBeGreaterThan(1)
    expect(tinyChunks.every((c) => c.length <= 80)).toBe(true)
  })

  it('triggers reply.md upload for replies over 12 KB or more than 3 chunks', () => {
    const shortMd = 'All checks passed.'
    expect(shouldAttachReplyDocument(shortMd, [shortMd])).toBe(false)

    const longMd = 'x'.repeat(13 * 1024)
    expect(shouldAttachReplyDocument(longMd, ['a'])).toBe(true)
    expect(shouldAttachReplyDocument(shortMd, ['1', '2', '3', '4'])).toBe(true)
    expect(buildReplyDocumentSummary('a '.repeat(500), 100).length).toBeLessThanOrEqual(100)
  })
})
