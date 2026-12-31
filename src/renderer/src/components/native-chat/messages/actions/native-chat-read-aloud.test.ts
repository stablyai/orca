import { describe, expect, it } from 'vitest'
import {
  detectSpeechLanguage,
  pickVoiceForLanguage,
  prepareReadAloudText
} from './native-chat-read-aloud'

describe('detectSpeechLanguage', () => {
  it('picks Korean for Hangul text', () => {
    expect(detectSpeechLanguage('안녕하세요, 오늘 날씨가 좋네요.')).toBe('ko-KR')
  })

  it('keeps Korean when the reply mixes in English words', () => {
    expect(detectSpeechLanguage('이 PR은 native chat에 Read Aloud 버튼을 추가합니다.')).toBe(
      'ko-KR'
    )
  })

  it('does not count kana-block punctuation as Japanese', () => {
    expect(detectSpeechLanguage('이 API・UI')).toBe('ko-KR')
    expect(detectSpeechLanguage('이 API/UI')).toBe('ko-KR')
  })

  it('picks English for Latin text', () => {
    expect(detectSpeechLanguage('Here is the fix for the button.')).toBe('en-US')
  })

  it('picks Japanese when kana is present, even with many kanji', () => {
    expect(detectSpeechLanguage('日本語の文章です。漢字も多いです。')).toBe('ja-JP')
  })

  it('picks Chinese for Han text without kana', () => {
    expect(detectSpeechLanguage('这是一段中文回复。')).toBe('zh-CN')
  })

  it('falls back to English for empty or symbol-only text', () => {
    expect(detectSpeechLanguage('')).toBe('en-US')
    expect(detectSpeechLanguage('12345 ...')).toBe('en-US')
  })
})

describe('prepareReadAloudText', () => {
  it('drops fenced code blocks and returns empty for code-only replies', () => {
    expect(prepareReadAloudText('```ts\nconst x = 1\n```')).toBe('')
  })

  it('matches fence boundaries so a longer fence can wrap shorter ones', () => {
    expect(prepareReadAloudText('````md\n```\ncode\n```\n````\nAfter')).toBe('After')
  })

  it('drops an unclosed fence through the end of the reply', () => {
    expect(prepareReadAloudText('Before\n```\nleak\nmore')).toBe('Before')
  })

  it('drops fenced code inside blockquotes', () => {
    expect(prepareReadAloudText('Before\n> ```js\n> const x = 1\n> ```\nAfter')).toBe(
      'Before After'
    )
  })

  it('drops fenced code inside list items and keeps prose after the list', () => {
    expect(prepareReadAloudText('- ```js\n  code\n  ```\n\nAfter')).toBe('After')
    expect(prepareReadAloudText('1. item\n\n   ```js\n   code\n   ```\n\nAfter')).toBe('item After')
  })

  it('ends a quoted fence when the blockquote ends and keeps the following prose', () => {
    expect(prepareReadAloudText('> ```js\n> code\n\nAfter')).toBe('After')
  })

  it('treats a backtick line with backticks in its info string as inline code', () => {
    expect(prepareReadAloudText('Before\n```sample```\nAfter')).toBe('Before sample After')
  })

  it('keeps inline code verbatim through markdown cleanup', () => {
    expect(prepareReadAloudText('Use `Array<string>` and `a * b`.')).toBe(
      'Use Array<string> and a * b.'
    )
  })

  it('drops reference-style images with their definitions', () => {
    expect(prepareReadAloudText('![screenshot][shot]\n\n[shot]: https://example.com/a.png')).toBe(
      ''
    )
  })

  it('keeps angle-bracket comparisons in prose', () => {
    expect(prepareReadAloudText('Keep 1 < 2 and 3 > 2.')).toBe('Keep 1 < 2 and 3 > 2.')
    expect(prepareReadAloudText('If a < b then stop.\n\nOtherwise c > d wins.')).toBe(
      'If a < b then stop. Otherwise c > d wins.'
    )
  })

  it('does not let a quoted fence line close an unquoted fence', () => {
    expect(prepareReadAloudText('Before\n```md\n> ```\ncode\n```\nAfter')).toBe('Before After')
  })

  it('drops images and links whose destination or label contains nested brackets and parens', () => {
    expect(prepareReadAloudText('![plot](https://example.com/plot_(final).png)')).toBe('')
    expect(prepareReadAloudText('[docs](https://example.com/a_(b))')).toBe('docs')
    expect(prepareReadAloudText('See [the [docs]](https://example.com) now.')).toBe(
      'See the [docs] now.'
    )
  })

  it('speaks the visible label of autolinks instead of dropping them as tags', () => {
    expect(prepareReadAloudText('Open <https://example.com> or mail <dev@example.com>.')).toBe(
      'Open https://example.com or mail dev@example.com.'
    )
  })

  it('accepts titles whose parentheses or quotes are unbalanced', () => {
    expect(prepareReadAloudText('[docs](url "Draft (v2")')).toBe('docs')
    expect(prepareReadAloudText('![plot](image.png "Draft (v2")')).toBe('')
    expect(prepareReadAloudText('[docs](url "t)it")')).toBe('docs')
    expect(prepareReadAloudText('[docs](<https://example.com/a(b> "x")')).toBe('docs')
  })

  it('allows one line ending before a link destination but not a blank line', () => {
    expect(prepareReadAloudText('[docs](\nurl)')).toBe('docs')
    expect(prepareReadAloudText('![plot](\nimage.png)')).toBe('')
    expect(prepareReadAloudText('[docs](\n\nurl)')).toBe('[docs]( url)')
  })

  it('accepts titles after angle-bracket destinations and across line breaks', () => {
    expect(prepareReadAloudText('[docs](<https://example.com> "Docs")')).toBe('docs')
    expect(prepareReadAloudText('[docs](https://example.com "Docs")')).toBe('docs')
    expect(prepareReadAloudText('![plot](image.png\n "Plot")')).toBe('')
  })

  it('keeps scanning after an unmatched opening bracket', () => {
    expect(
      prepareReadAloudText('An unmatched [ bracket.\n\nSee [docs](https://example.com) now.')
    ).toBe('An unmatched [ bracket. See docs now.')
  })

  it('drops images nested inside link labels', () => {
    expect(prepareReadAloudText('[![logo](image.png)](https://example.com)')).toBe('')
    expect(prepareReadAloudText('See [![logo](image.png)](https://example.com) here.')).toBe(
      'See here.'
    )
  })

  it('finishes quickly on deeply nested link labels', () => {
    const nested = `${'['.repeat(10_000)}a${'](u)'.repeat(10_000)}`
    expect(prepareReadAloudText(nested)).toBe('a')
    const unclosed = `${'['.repeat(20_000)}a](u${')'.repeat(20_000)}`
    expect(prepareReadAloudText(unclosed)).toBe(`${'['.repeat(19_999)}a${')'.repeat(19_999)}`)
  })

  it('finishes quickly on long unclosed autolink candidates', () => {
    const emailish = `<a@${'a.'.repeat(99_998)}`
    expect(prepareReadAloudText(emailish)).toBe(emailish)
    const schemeish = `<a${'a'.repeat(199_000)}`
    expect(prepareReadAloudText(schemeish)).toBe(schemeish)
  })

  it('pairs backtick runs of equal length and leaves unmatched runs literal', () => {
    expect(prepareReadAloudText('``a ` b`` and `c`')).toBe('a ` b and c')
    expect(prepareReadAloudText('a ` b')).toBe('a ` b')
    const longRun = `x${'`'.repeat(5000)}y`
    expect(prepareReadAloudText(longRun)).toBe(longRun)
  })

  it('drops an unclosed HTML comment through the end of the reply', () => {
    expect(prepareReadAloudText('Keep <!-- hidden\nmore')).toBe('Keep')
  })

  it('ignores code markers inside HTML comments and keeps comments inside inline code', () => {
    expect(prepareReadAloudText('<!-- ` -->Visible<!-- ` -->')).toBe('Visible')
    expect(prepareReadAloudText('<!--\n```\n-->\nVisible')).toBe('Visible')
    expect(prepareReadAloudText('Use `<!-- note -->` here')).toBe('Use <!-- note --> here')
  })

  it('keeps escaped punctuation as literal text', () => {
    expect(prepareReadAloudText('Use \\*literal\\*.')).toBe('Use *literal*.')
    expect(prepareReadAloudText('a \\_b\\_ c')).toBe('a _b_ c')
  })

  it('decodes character references in prose but not inside inline code', () => {
    expect(prepareReadAloudText('Tom &amp; Jerry')).toBe('Tom & Jerry')
    expect(prepareReadAloudText('&#xC548;&#xB155;')).toBe('안녕')
    expect(prepareReadAloudText('Keep `&amp;` and &lt;b&gt;.')).toBe('Keep &amp; and <b>.')
    expect(prepareReadAloudText('Keep &unknown; as is.')).toBe('Keep &unknown; as is.')
  })

  it('finishes quickly on a long backtick line before a line separator', () => {
    expect(prepareReadAloudText(`${'`'.repeat(64_000)}\u2028x`)).toBe('')
    expect(prepareReadAloudText(`${'~'.repeat(64_000)}\u2028x`)).toBe('')
  })

  it('does not let backticks inside a fence consume inline code after it', () => {
    expect(prepareReadAloudText('~~~\n`\n~~~\n`x`')).toBe('x')
  })

  it('keeps inline-code pairing inside its Markdown block', () => {
    expect(prepareReadAloudText('`oops\n~~~\n`\n~~~\nAfter')).toBe('`oops After')
    expect(prepareReadAloudText('a ` b\n\nc ` d')).toBe('a ` b c ` d')
  })

  it('keeps reference-style brackets literal when no definition matches', () => {
    expect(prepareReadAloudText('Press [Ctrl][C] to copy.')).toBe('Press [Ctrl][C] to copy.')
    expect(prepareReadAloudText('See [the docs][docs] and ![logo][img].')).toBe(
      'See [the docs][docs] and ![logo][img].'
    )
  })

  it('drops the reference label when a matching definition exists', () => {
    expect(prepareReadAloudText('See [the docs][docs] now.\n\n[docs]: https://example.com')).toBe(
      'See the docs now.'
    )
    expect(prepareReadAloudText('See [docs][] now.\n\n[DOCS]: https://example.com')).toBe(
      'See docs now.'
    )
    expect(prepareReadAloudText('Logo ![logo][img] here.\n\n[img]: logo.png')).toBe('Logo here.')
  })

  it('keeps asterisks and tildes that are not emphasis delimiters', () => {
    expect(prepareReadAloudText('Compute 2 * 3 = 6.')).toBe('Compute 2 * 3 = 6.')
    expect(prepareReadAloudText('Compute 2 ** 3 = 8.')).toBe('Compute 2 ** 3 = 8.')
    expect(prepareReadAloudText('about ~5 items')).toBe('about ~5 items')
    expect(prepareReadAloudText('an unmatched * marker')).toBe('an unmatched * marker')
  })

  it('strips matched emphasis and strikethrough delimiters', () => {
    expect(prepareReadAloudText('This is *italic* and **bold** and ~~gone~~ text.')).toBe(
      'This is italic and bold and gone text.'
    )
    expect(prepareReadAloudText('A *b **c** d* e.')).toBe('A b c d e.')
    expect(prepareReadAloudText('Use ~single~ here.')).toBe('Use ~single~ here.')
  })

  it('consumes shared emphasis runs partially and ignores discarded openers', () => {
    expect(prepareReadAloudText('***bold** italic*')).toBe('bold italic')
    expect(prepareReadAloudText('**bold *italic***')).toBe('bold italic')
    expect(prepareReadAloudText('*a _b* ~c **d e_ f**')).toBe('a _b ~c d e_ f')
    expect(prepareReadAloudText('**a*b**')).toBe('a*b')
    expect(prepareReadAloudText('~~a~b~~')).toBe('a~b')
    expect(prepareReadAloudText('**a _b* c_ d*')).toBe('a _b c_ d')
  })

  it('does not treat bracket pairs that cross a blank line as images or links', () => {
    expect(prepareReadAloudText('Before\n![alt\n\nImportant paragraph](url)\nAfter')).toBe(
      'Before ![alt Important paragraph](url) After'
    )
    expect(prepareReadAloudText('[see\n\nmore](url)')).toBe('[see more](url)')
    expect(prepareReadAloudText('[multi\nline](url)')).toBe('multi line')
    expect(prepareReadAloudText('![multi\nline](img.png)')).toBe('')
    expect(prepareReadAloudText('![Step\n2. Important](img.png)')).toBe('')
    expect(prepareReadAloudText('![Step\n1. Important](img.png)')).toBe(
      '![Step Important](img.png)'
    )
  })

  it('ignores backticks inside complete HTML tags', () => {
    expect(
      prepareReadAloudText(
        'Before <span title="`">Important</span> <span title="`">visible</span> After'
      )
    ).toBe('Before Important visible After')
  })

  it('rejects invalid reference definitions', () => {
    expect(prepareReadAloudText('![important]\n\n[important]: this is a sentence')).toBe(
      '![important] [important]: this is a sentence'
    )
    expect(prepareReadAloudText('[docs]\n\n[docs]: https://example.com "Docs title"')).toBe('docs')
    expect(prepareReadAloudText('[docs]\n\n[docs]: https://example.com trailing')).toBe(
      '[docs] [docs]: https://example.com trailing'
    )
  })

  it('does not treat a backslash-space as an escaped destination space', () => {
    expect(prepareReadAloudText('![plot](some\\ image)')).toBe('![plot](some\\ image)')
    expect(prepareReadAloudText('![plot](some\\*image)')).toBe('')
  })

  it('requires whitespace between a destination and its title', () => {
    expect(prepareReadAloudText('![plot](<url>"title")')).toBe('![plot](<url>"title")')
    expect(prepareReadAloudText('![plot](<url> "title")')).toBe('')
  })

  it('tracks the enclosing list indentation for fences', () => {
    expect(prepareReadAloudText('10. item\n\n    ```js\n    secret\n    ```\n\nAfter')).toBe(
      'item After'
    )
    expect(prepareReadAloudText('- item\n\n  ```js\n  secret\n\nAfter')).toBe('item After')
  })

  it('preserves significant spaces inside inline code', () => {
    expect(prepareReadAloudText('Use` command` now')).toBe('Use command now')
    expect(prepareReadAloudText('` padded `')).toBe('padded')
    expect(prepareReadAloudText('a`  `b')).toBe('a b')
  })

  it('unwraps shortcut links that have a reference definition', () => {
    expect(prepareReadAloudText('[docs]\n\n[docs]: https://example.com')).toBe('docs')
    expect(prepareReadAloudText('See [docs] and [other].')).toBe('See [docs] and [other].')
  })

  it('keeps blocks separate when a fenced code block is removed', () => {
    expect(
      prepareReadAloudText('Before\n![alt\n```js\nignored\n```\nImportant paragraph](url)\nAfter')
    ).toBe('Before ![alt Important paragraph](url) After')
    expect(prepareReadAloudText('Before\n```\ncode\n```\nAfter')).toBe('Before After')
  })

  it('bounds link destinations and titles to the current block', () => {
    expect(
      prepareReadAloudText(
        'Before\n![alt](url "title\n# Important heading\nImportant paragraph")\nAfter'
      )
    ).toBe('Before ![alt](url "title Important heading Important paragraph") After')
    expect(prepareReadAloudText('Before\n[docs](url "title\n# Heading\nmore")\nAfter')).toBe(
      'Before [docs](url "title Heading more") After'
    )
    expect(prepareReadAloudText('[docs](url "multi\nline title")')).toBe('docs')
  })

  it('keeps shortcut image markup without a reference definition as text', () => {
    expect(prepareReadAloudText('Use ![important] here.')).toBe('Use ![important] here.')
    expect(prepareReadAloudText('![important]')).toBe('![important]')
    expect(prepareReadAloudText('![important]\n\n[important]: image.png')).toBe('')
  })

  it('keeps escaped backticks literal and still pairs genuine code spans', () => {
    expect(prepareReadAloudText('Use \\`literal\\` and **bold**.')).toBe('Use `literal` and bold.')
    expect(prepareReadAloudText('\\`code` here')).toBe('`code` here')
    expect(prepareReadAloudText('\\``code` here')).toBe('`code here')
    expect(prepareReadAloudText('`a\\` b')).toBe('a\\ b')
    expect(prepareReadAloudText('run `pnpm test` now')).toBe('run pnpm test now')
  })

  it('keeps scanning after a malformed link or image destination', () => {
    expect(prepareReadAloudText('[draft](not a link) See [docs](url) ![plot](image.png)')).toBe(
      '[draft](not a link) See docs'
    )
    expect(prepareReadAloudText('![draft](not a link) then [docs](url)')).toBe(
      '![draft](not a link) then docs'
    )
    expect(prepareReadAloudText('[docs](a(b "title")')).toBe('[docs](a(b "title")')
    expect(prepareReadAloudText('![plot](a(b "title")')).toBe('![plot](a(b "title")')
    expect(prepareReadAloudText('[docs](a(b) "title")')).toBe('docs')
  })

  it('never lets decoded character references forge stash placeholders', () => {
    const input = `\`${'x'.repeat(100_000)}\`${'&#57344;0&#57345;'.repeat(5_800)}`
    const output = prepareReadAloudText(input)
    expect(output).toBe(`${'x'.repeat(100_000)}${'&#57344;0&#57345;'.repeat(5_800)}`)
    expect(prepareReadAloudText('&#xE000;0&#xE001;')).toBe('&#xE000;0&#xE001;')
  })

  it('ignores private-use sentinel characters typed into the reply', () => {
    expect(prepareReadAloudText('Use `x` \uE0000\uE001')).toBe('Use x 0')
  })

  it('finishes quickly on bracket-heavy text', () => {
    expect(prepareReadAloudText('['.repeat(200_000)).length).toBe(200_000)
    expect(prepareReadAloudText('[a]('.repeat(40_000))).not.toContain('undefined')
    const farClosers = `${'['.repeat(100_000)}${']'.repeat(100_000)}`
    expect(prepareReadAloudText(farClosers)).toBe(farClosers)
    expect(prepareReadAloudText('[a\n'.repeat(66_000)).startsWith('[a [a')).toBe(true)
    const longUnderscores = `a${'_'.repeat(100_000)}b`
    expect(prepareReadAloudText(longUnderscores)).toBe(longUnderscores)
  })

  it('finishes quickly on nested malformed link candidates and long reference labels', () => {
    const nested = `${'[a]('.repeat(20_000)}x y${')'.repeat(20_000)}`
    expect(prepareReadAloudText(nested).length).toBeGreaterThan(0)
    const angle = `${'[a](<'.repeat(20_000)}x`
    expect(prepareReadAloudText(angle).length).toBeGreaterThan(0)
    const labels = `${'['.repeat(48_000)}x${'][]'.repeat(48_000)}`
    expect(prepareReadAloudText(labels).length).toBeGreaterThan(0)
  })

  it('finishes quickly when nested candidates share one title or whitespace run', () => {
    const n = 32_000
    const sharedTitle = `${'[a]('.repeat(n)}x "${'z'.repeat(n)}"bad${')'.repeat(n)}`
    expect(prepareReadAloudText(sharedTitle).length).toBeGreaterThan(0)
    const sharedSpaces = `${'[a]('.repeat(n)}x${' '.repeat(n)}"t"bad${')'.repeat(n)}`
    expect(prepareReadAloudText(sharedSpaces).length).toBeGreaterThan(0)
  })

  it('keeps link labels and inline code, drops images and tags', () => {
    expect(
      prepareReadAloudText(
        'See [the docs](https://example.com) and run `pnpm test` ![shot](a.png) <b>now</b>.'
      )
    ).toBe('See the docs and run pnpm test now .')
  })

  it('strips headings, list markers, quotes and emphasis', () => {
    expect(prepareReadAloudText('## Title\n- **bold** item\n> quoted _text_\n1. first')).toBe(
      'Title bold item quoted text first'
    )
  })

  it('flattens table rows into words', () => {
    expect(prepareReadAloudText('| Name | Value |\n| --- | --- |\n| a | b |')).toBe(
      'Name Value a b'
    )
  })

  it('rejects unescaped opening brackets in reference labels', () => {
    expect(prepareReadAloudText('[a[b]: url')).toBe('[a[b]: url')
    expect(prepareReadAloudText('[a\\[b]\n\n[a\\[b]: url')).toBe('a[b')
  })

  it('does not join a block-opening line into a reference definition', () => {
    expect(prepareReadAloudText('[ref]: url "title\n# Important"')).toBe(
      '[ref]: url "title Important"'
    )
  })

  it('keeps emphasis inside one paragraph block', () => {
    expect(prepareReadAloudText('*one\n\ntwo*')).toBe('*one two*')
    expect(prepareReadAloudText('*one\ntwo*')).toBe('one two')
  })

  it('treats spaced horizontal rules as rules', () => {
    expect(prepareReadAloudText('* * *')).toBe('')
    expect(prepareReadAloudText('_ _ _')).toBe('')
    expect(prepareReadAloudText('- - -')).toBe('')
  })

  it('rejects inline image destinations whose code held whitespace', () => {
    expect(prepareReadAloudText('![plot](`this is prose`)')).toBe('![plot](this is prose)')
    expect(prepareReadAloudText('![plot](image.png)')).toBe('')
  })

  it('keeps underscores inside identifiers', () => {
    expect(prepareReadAloudText('call my_func_name today')).toBe('call my_func_name today')
    expect(prepareReadAloudText('Read FOO__BAR from the environment.')).toBe(
      'Read FOO__BAR from the environment.'
    )
    expect(prepareReadAloudText('__bold__ text')).toBe('bold text')
  })

  it('closes a list-item fence only within the three-space closing indent', () => {
    expect(prepareReadAloudText('- item\n\n  ```\n      ```\n  secret\n  ```\nAfter')).toBe(
      'item After'
    )
    expect(prepareReadAloudText('- item\n\n  ```\n  code\n     ```\nAfter')).toBe('item After')
  })

  it('keeps block boundaries when stripping block-opening HTML comments', () => {
    expect(prepareReadAloudText('Before\n![alt\n<!-- -->Important paragraph](url)\nAfter')).toBe(
      'Before ![alt Important paragraph](url) After'
    )
    expect(prepareReadAloudText('Before\n   <!-- note -->\nAfter')).toBe('Before After')
    expect(prepareReadAloudText('Keep <!-- hidden --> visible')).toBe('Keep visible')
  })

  it('does not let definition-like lines interrupt a paragraph', () => {
    expect(prepareReadAloudText('Before\n[warning]: something\nAfter')).toBe(
      'Before [warning]: something After'
    )
    expect(prepareReadAloudText('Before\n[warning]: something\nAfter\n\nSee [warning].')).toBe(
      'Before [warning]: something After See [warning].'
    )
    expect(prepareReadAloudText('# Heading\n[docs]: https://example.com\n\n[docs]')).toBe(
      'Heading docs'
    )
    expect(prepareReadAloudText('[a]: https://a.example\n[b]: https://b.example\n\n[a] [b]')).toBe(
      'a b'
    )
  })

  it('does not treat image or link markup inside HTML attributes as links', () => {
    expect(prepareReadAloudText('Before <span title="![x">Important</span>](url) After')).toBe(
      'Before Important ](url) After'
    )
    expect(prepareReadAloudText('Before <a title="[docs](url)">Important</a> After')).toBe(
      'Before Important After'
    )
  })

  it('parses reference definitions whose destination or title is on the next line', () => {
    expect(prepareReadAloudText('![plot]\n\n[plot]:\n  image.png')).toBe('')
    expect(prepareReadAloudText('![plot]\n\n[plot]: image.png\n  "A plot"')).toBe('')
    expect(prepareReadAloudText('[plot]: image.png\nAfter\n\n[plot]')).toBe('After plot')
    expect(prepareReadAloudText('Before\n[plot]: image.png\n  "A plot"')).toBe(
      'Before [plot]: image.png "A plot"'
    )
  })

  it('keeps definitions out of list paragraph continuations', () => {
    expect(prepareReadAloudText('- item\n[warning]: something\nAfter')).toBe(
      'item [warning]: something After'
    )
    expect(prepareReadAloudText('- item\n\n[warning]: something\n\n[warning]')).toBe('item warning')
  })

  it('keeps unknown tag-shaped text such as type arguments', () => {
    expect(prepareReadAloudText('Use Array<string> here.')).toBe('Use Array<string> here.')
    expect(prepareReadAloudText('Use <kbd>Ctrl</kbd> and <b>bold</b>.')).toBe('Use Ctrl and bold .')
  })

  it('matches reference labels that contain identical code spans', () => {
    expect(prepareReadAloudText('[`x`]\n\n[`x`]: url')).toBe('x')
    expect(prepareReadAloudText('![`x`]\n\n[`x`]: url')).toBe('')
  })

  it('rejects a definition whose stashed code destination held whitespace', () => {
    expect(prepareReadAloudText('[warning]: `this is prose`')).toBe('[warning]: this is prose')
  })

  it('classifies many comments on one line in linear time', () => {
    expect(prepareReadAloudText(`Visible\n${'<!---->'.repeat(28_000)}`)).toBe('Visible')
    expect(prepareReadAloudText('Before\n<!---->\nAfter')).toBe('Before After')
  })

  it('matches escaped reference labels regardless of where the escape appears', () => {
    expect(prepareReadAloudText('[a\\*b]\n\n[a\\*b]: url')).toBe('a*b')
    expect(prepareReadAloudText('![a\\*b]\n\n[a\\*b]: url')).toBe('')
    expect(prepareReadAloudText('Use \\*literal\\* and [a\\*b]\n\n[a\\*b]: url')).toBe(
      'Use *literal* and a*b'
    )
  })
})

describe('pickVoiceForLanguage', () => {
  const voices = [
    { lang: 'en-US', name: 'English US', default: true, localService: true },
    { lang: 'ko-KR', name: 'Korean A', localService: true },
    { lang: 'ko-KR', name: 'Korean B', default: true, localService: true },
    { lang: 'ja-JP', name: 'Japanese', localService: true }
  ]

  it('prefers the default exact-language voice', () => {
    expect(pickVoiceForLanguage(voices, 'ko-KR')?.name).toBe('Korean B')
  })

  it('matches case and underscore variants of the language tag', () => {
    expect(pickVoiceForLanguage(voices, 'JA_jp')?.name).toBe('Japanese')
  })

  it('falls back to the same primary language on another region', () => {
    expect(
      pickVoiceForLanguage([{ lang: 'en-GB', name: 'English UK', localService: true }], 'en-US')
        ?.name
    ).toBe('English UK')
  })

  it('returns undefined when no voice speaks the language', () => {
    expect(pickVoiceForLanguage(voices, 'fr-FR')).toBeUndefined()
  })

  it('never selects a remote voice, even as the only match', () => {
    expect(
      pickVoiceForLanguage(
        [
          { lang: 'en-US', name: 'Remote US', default: true, localService: false },
          { lang: 'en-US', name: 'Unknown origin' }
        ],
        'en-US'
      )
    ).toBeUndefined()
    expect(
      pickVoiceForLanguage(
        [
          { lang: 'en-US', name: 'Remote US', default: true, localService: false },
          { lang: 'en-US', name: 'Local US', localService: true }
        ],
        'en-US'
      )?.name
    ).toBe('Local US')
  })
})
