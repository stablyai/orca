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
      'Use {code} in [note] with --flag, f(x), a_b_c, 2 - 1, !x.png!, C:\\\\Users\\\\\\_x and :) [~jdoe]\nbq. no'
    )
  ).toBe(
    'Use \\{code} in \\[note\\] with \\-\\-flag, f\\(x), a_b_c, 2 - 1, \\!x.png!, C:\\Users&#92;\\_x and &#58;) [~jdoe]\nbq&#46; no'
  )
})

it('sends wiki markup typed by the user unchanged', async () => {
  const wiki = '# Open *Save*\n{code:java}\nint a = 1;\n{code}'
  expect(await markdownToWikiMarkup(wiki)).toBe(wiki)
})
