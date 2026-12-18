import { describe, expect, it } from 'vitest'
import {
  buildReplyDocumentSummary,
  chunkTelegramHtml,
  escapeTelegramHtml,
  markdownToTelegramHtml,
  stripTelegramHtml,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'

describe('telegram-format', () => {
  it.each([
    'rg --glob "**/*.ts" --glob "**/*.tsx"',
    'rg --glob "**/src/*.ts" --glob "**/test/*.ts"',
    `paths: ['src/**', 'lib/**']`
  ])('keeps the stars of quoted recursive globs: %s', (command) => {
    expect(markdownToTelegramHtml(command)).toBe(command)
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

  it('folds only a quote with two spaces after its first >, in every message of a split answer', () => {
    expect(markdownToTelegramHtml(`${'> line\n'.repeat(11)}\n>  # Log\n> **b**`)).toBe(
      `<blockquote>${'line\n'.repeat(10)}line</blockquote>\n\n<blockquote expandable><b>Log</b>\n<b>b</b></blockquote>`
    )
    expect(markdownToTelegramHtml('>  # Log', 'plain')).toBe('<blockquote># Log</blockquote>')
    expect(markdownToTelegramHtml('>  ```\n>  x\n>  ```\n> y')).toBe(
      '<pre><code>x</code></pre>\n<blockquote>y</blockquote>'
    )
    expect(markdownToTelegramHtml('- ```\n  >  a\n  > b')).toBe(
      '• ```\n<blockquote>a\nb</blockquote>'
    )
    const literal = '**> 5 minutes**\n\n> ```\n>  x\n> ```\n\n> a\n>  b\n> >  c'
    expect(markdownToTelegramHtml(literal)).toBe(
      '<b>&gt; 5 minutes</b>\n\n<pre><code> x</code></pre>\n\n<blockquote>a\n b\n&gt;  c</blockquote>'
    )

    const chunks = chunkTelegramHtml(markdownToTelegramHtml(`>  ${'x'.repeat(5000)}`))
    expect(chunks).toHaveLength(2)
    for (const chunk of chunks) {
      expect(chunk).toMatch(/^<blockquote expandable>x+<\/blockquote>$/)
    }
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

  it('keeps a list command or code fence with pipes immediately after a table intact', () => {
    const afterTable = (line: string) =>
      markdownToTelegramHtml(`File | State\n--- | ---\napp.log | OK\n${line}`)
    expect(afterTable('- Run `cat app.log | grep ERROR | head`')).toBe(
      '• <b>app.log</b>\n  State: OK\n• Run <code>cat app.log | grep ERROR | head</code>'
    )
    expect(afterTable('```sh title="a | b"\nls | wc\n```')).toBe(
      '• <b>app.log</b>\n  State: OK\n<pre><code class="language-sh">ls | wc</code></pre>'
    )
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

  it('sends an image as a link, since Telegram text cannot show one', () => {
    expect(
      markdownToTelegramHtml(
        '![chart](https://a.example/c.png) [![CI](https://a.example/b.svg)](https://a.example/run)'
      )
    ).toBe('<a href="https://a.example/c.png">chart</a> <a href="https://a.example/run">CI</a>')
  })

  it('nests bold and italic that start or end together, since Telegram refuses overlapping tags', () => {
    expect(markdownToTelegramHtml('**bold *both***')).toBe('<b>bold <i>both</i></b>')
    expect(markdownToTelegramHtml('***both* bold**')).toBe('<i><b>both</b></i><b> bold</b>')
  })

  it('reads italics inside Chinese and Japanese sentences, but keeps the stars of formulas and globs', () => {
    expect(markdownToTelegramHtml('這是*重點*內容')).toBe('這是<i>重點</i>內容')
    expect(markdownToTelegramHtml('これは*重要*です')).toBe('これは<i>重要</i>です')
    expect(markdownToTelegramHtml('這是*重點*，請看')).toBe('這是<i>重點</i>，請看')
    for (const literal of [
      '2*3*4',
      '長*寬*高',
      '費用=人數*天數*單價',
      '費用=  人數*天數*單價',
      '費用=\t人數*天數*單價',
      '檔案*.ts和*.js',
      '「*foo」或「bar*」'
    ]) {
      expect(markdownToTelegramHtml(literal)).toBe(literal)
    }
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
      '<a href="https://a.example">a[b</a>'
    )
    expect(markdownToTelegramHtml('**%USERPROFILE%\\.claude**')).toBe(
      '<b>%USERPROFILE%\\.claude</b>'
    )
    expect(markdownToTelegramHtml('[log](C:\\logs\\(old)\\a.txt)')).toBe('log')
    expect(markdownToTelegramHtml('[log](C:\\logs\\(old\\)\\a.txt)')).toBe('log')
    expect(markdownToTelegramHtml('[d](<https://a.example/a(b>)')).toBe(
      '<a href="https://a.example/a(b">d</a>'
    )
    expect(markdownToTelegramHtml('[report](</Users/x/My Documents/report.pdf>)')).toBe('report')
    expect(markdownToTelegramHtml('[x](<https://a.example/a\nb>)')).not.toContain('href=')
    expect(markdownToTelegramHtml('[x](<https://a.example/`a`>)')).not.toContain('href=')
  })

  it('reads italics at the edge of bold or struck text without pairing marks across two bold words', () => {
    expect(markdownToTelegramHtml('**_Note:_** see **step _two_**')).toBe(
      '<b><i>Note:</i></b> see <b>step <i>two</i></b>'
    )
    expect(markdownToTelegramHtml('~~_old_~~ ~~*older*~~')).toBe(
      '<s><i>old</i></s> <s><i>older</i></s>'
    )
    expect(markdownToTelegramHtml('**_id** and **name_**')).toBe('<b>_id</b> and <b>name_</b>')
    expect(markdownToTelegramHtml('**__init__** **_foo_bar**')).toBe(
      '<b>__init__</b> <b>_foo_bar</b>'
    )
  })

  it('keeps the brackets of a bare link that touches other text, so two addresses never join', () => {
    expect(markdownToTelegramHtml('https://a.example/x<https://b.example/y>')).toBe(
      'https://a.example/x&lt;https://b.example/y&gt;'
    )
    expect(markdownToTelegramHtml('(<https://a.example>) **<https://b.example>**')).toBe(
      '(https://a.example) <b>https://b.example</b>'
    )
  })

  it('never lets a character reference build a tag or name a placeholder', () => {
    expect(
      markdownToTelegramHtml(
        '`k` a <b&#114;> &lt;b&gt; <br&#32;/> *Dun&#101;* [r](https://a.example/&#xE000;CODE0&#xE001;)'
      )
    ).toBe(
      '<code>k</code> a &lt;br&gt; &lt;b&gt; &lt;br /&gt; <i>Dune</i> <a href="https://a.example/&amp;#xE000;CODE0&amp;#xE001;">r</a>'
    )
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

  it('preserves a trailing escaped pipe in overflow table cells', () => {
    const html = markdownToTelegramHtml('| A | B |\n| --- | --- |\n| x | y | foo\\|')
    expect(html).toContain('foo|')
    expect(html).not.toContain('foo\\')
  })
})
