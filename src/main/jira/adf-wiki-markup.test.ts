import { expect, it } from 'vitest'
import { markdownToWikiMarkup } from './adf-wiki-markup'

// Expected markup was checked by rendering it with Atlassian's own atlassian-renderer 9.0.3.
it('writes Markdown as the wiki markup Jira Server renders the same way', async () => {
  const markdown = `## Fixed in **main**

*stale* ~~old~~ \`a}\` **bold**face, see [a | b](https://x.y/a_b?q=[1]) and https://x.y/c_d
second line

1. One
   - nested \`x\`
2. Two
   \`\`\`python
   def f(**kw):

       return 1
   \`\`\`

\`\`\`ts
const a = 1
\`\`\`

| Mode | Works |
| - | - |
| a \\| b | |

> quoted

3. third`
  expect(await markdownToWikiMarkup(markdown)).toBe(`h2. Fixed in *main*

_stale_ -old- {{a&#125;}} {*}bold{*}face, see [a &#124; b|https://x.y/a_b?q=%5B1%5D] and [https://x.y/c_d]
second line

# One
#* nested {{x}}
# Two
{code:python}
def f(**kw):

    return 1
{code}

{noformat}
const a = 1
{noformat}

||Mode||Works||
|a &#124; b| |

{quote}
quoted
{quote}

3. third`)
})

it('keeps typed text literal in Jira, except user mentions', async () => {
  expect(
    await markdownToWikiMarkup(
      '**Note** Use {code} in [note] with --flag, f(x), a_b_c, 2 - 1, !x.png!, C:\\\\Users\\\\\\_x and :) [~jdoe]\nbq. no {{x}} for \\[~jane.a_b@example.com]'
    )
  ).toBe(
    '*Note* Use \\{code} in \\[note\\] with \\-\\-flag, f\\(x), a_b_c, 2 - 1, \\!x.png!, C:\\Users&#92;\\_x and &#58;) [~jdoe]\nbq&#46; no \\{\\{x}} for [~jane.a_b@example.com]'
  )
})

it.each([
  '# Open *Save*\n{code:java}\nint a = 1;\n{code}',
  '# Repro\n# Open {{Foo.java}}',
  '# Attach [^log 1.txt]',
  'See !shot 1.png!',
  'See !shot.png|thumbnail!',
  '# Go to [the steps|#steps]',
  '* one\n** nested',
  'bq. quoted *text*',
  '{info:title=Note}\n# Step\n{info}',
  '|a|*b*|\n|c|d|',
  'h3. Root cause\n{code:bash}\n# rebuild\npnpm build\n{code}\nFixed in [PR 12](https://x.y/12)',
  '{code:python}\n# load\ncfg = f"**{name}**"\n{code}',
  '{noformat}\n```\na\n```\n{noformat}',
  '# One\n#* nested\n# Two',
  '- a\n-- b',
  '[Share|file://srv/a.docx]',
  'Text {code}int a;{code} end',
  '# One\n# Two'
])('sends wiki markup typed by the user unchanged: %s', async (wiki) => {
  expect(await markdownToWikiMarkup(wiki)).toBe(wiki)
})

it.each([
  ['## Use `{{x}}`\n`` ` !a.png! ``', 'h2. Use {{\\{\\{x&#125;&#125;}}\n\n{{` \\!a.png!}}'],
  ['## Why[^1]\n\n| a | b |\n|:-|-:|\n| c | d |', 'h2. Why\\[\\^1\\]\n\n||a||b||\n|c|d|'],
  ['```\n{code}\na\n{code}\n```', '{noformat}\n{code}\na\n{code}\n{noformat}'],
  [
    '~~~\n\\[~a@b.c]\n~~~\n\n`\\[~a@b.c]` \\[~a@b.c]',
    '{noformat}\n\\[~a@b.c]\n{noformat}\n\n{{&#92;\\[\\~a@b.c\\]}} [~a@b.c]'
  ]
])('still converts Markdown that only resembles wiki markup: %s', async (markdown, wiki) => {
  expect(await markdownToWikiMarkup(markdown)).toBe(wiki)
})

it('keeps the destination of links with an empty label', async () => {
  expect(
    await markdownToWikiMarkup('see [](https://x.y/a) and [][r] end\n\n[r]: https://x.y/b')
  ).toBe('see [https://x.y/a] and [https://x.y/b] end')
})

it('does not wrap inline code braces in extra braces beside adjacent text', async () => {
  expect(
    await markdownToWikiMarkup(
      'all `PR`s, `foo`/`bar`, foo`bar`baz, `a}`s, [`PR`s](https://x.y/p), and foo**bar**baz'
    )
  ).toBe(
    'all {{PR}}s, {{foo}}/{{bar}}, foo{{bar}}baz, {{a&#125;}}s, [{{PR}}s|https://x.y/p], and foo{*}bar{*}baz'
  )
})
