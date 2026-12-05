import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import { detectTerminalMath } from './terminal-math-detector'

async function detect(
  output: string,
  options: Partial<Parameters<typeof detectTerminalMath>[1]> = {}
) {
  const viewport = { cols: 60, rows: 12, viewportY: 0, cursorBufferRow: null, ...options }
  const terminal = new Terminal({
    cols: viewport.cols,
    rows: Math.max(32, viewport.viewportY + viewport.rows),
    allowProposedApi: true
  })
  try {
    await new Promise<void>((done) => terminal.write(output.replaceAll('\n', '\r\n'), done))
    return detectTerminalMath(terminal.buffer.active, viewport)
  } finally {
    terminal.dispose()
  }
}

describe('detectTerminalMath', () => {
  it('pairs display delimiters and retains the environment for KaTeX', async () => {
    const matches = await detect(String.raw`$$x^2$$
$$
\int_0^1 x^2 \, dx = \frac{1}{3}
$$
\[\frac{1}{2}\]
\begin{align}
a &= b \\
c &= d
\end{align}`)

    expect(matches.map(({ tex, displayMode }) => [tex, displayMode])).toEqual([
      ['x^2', true],
      [String.raw`\int_0^1 x^2 \, dx = \frac{1}{3}`, true],
      [String.raw`\frac{1}{2}`, true],
      [
        String.raw`\begin{align}
a &= b \\
c &= d
\end{align}`,
        true
      ]
    ])
  })

  it('pairs the display block crossing both viewport edges and skips offscreen matches', async () => {
    const matches = await detect('$$z^2$$\n$$\nx^2 + y^2\n$$\n$$w^2$$', {
      viewportY: 2,
      rows: 1
    })

    expect(matches.map(({ tex, spans }) => [tex, spans.map(({ bufferRow }) => bufferRow)])).toEqual(
      [['x^2 + y^2', [1, 2, 3]]]
    )
  })

  it('pairs both inline delimiters and preserves their separate column ranges', async () => {
    const matches = await detect(String.raw`Use $E = mc^2$ and \(\sqrt{x}\)`)

    expect(
      matches.map(({ tex, displayMode, spans }) => [
        tex,
        displayMode,
        spans[0].startCol,
        spans[0].endCol,
        spans[0].contentEndCol,
        spans[0].hasTrailingText
      ])
    ).toEqual([
      ['E = mc^2', false, 4, 14, 15, true],
      [String.raw`\sqrt{x}`, false, 19, 31, 60, false]
    ])
  })

  it('maps wrapped text by xterm columns with a wide CJK glyph and a combined cell', async () => {
    const [math] = await detect('漢 e\u0301 $x^2+y$', { cols: 8 })

    expect(math.tex).toBe('x^2+y')
    expect(
      math.spans.map(({ bufferRow, startCol, endCol }) => [bufferRow, startCol, endCol])
    ).toEqual([
      [0, 5, 8],
      [1, 0, 4]
    ])
  })

  it('strips box rails and padding from TeX and keeps each span inside the frame', async () => {
    const [math] = await detect('│ $$     │\n│ x^2 + y│\n│ $$     │')

    expect(math.tex).toBe('x^2 + y')
    expect(
      math.spans.map(({ startCol, endCol, contentStartCol, contentEndCol, frame }) => [
        startCol,
        endCol,
        contentStartCol,
        contentEndCol,
        frame
      ])
    ).toEqual([
      [2, 4, 2, 9, 'box'],
      [2, 9, 2, 9, 'box'],
      [2, 4, 2, 9, 'box']
    ])
  })

  it('strips quote gutters without discarding greater-than operators inside a formula', async () => {
    const [math] = await detect('> $$\n> x > 2\n> $$')

    expect(math.tex).toBe('x > 2')
  })

  it('keeps math in TUI output after a shell-like glyph', async () => {
    const matches = await detect('❯ $x^2$\n➜ The result is $y^2$')

    expect(matches.map(({ tex }) => tex)).toEqual(['x^2', 'y^2'])
  })

  it('recovers the next formula after a hard-wrapped Chinese paragraph', async () => {
    const matches = await detect(
      String.raw`我们定义 $q(x_t \mid x_{t-1}) = \mathcal{N}(x_t;
  \sqrt{1-\beta_t} x_{t-1}, \beta_t I)$，然后定义 $p_\theta(x_{t-1} \mid x_t)$。`,
      {
        cols: 120
      }
    )

    expect(matches.map(({ tex }) => tex)).toEqual([String.raw`p_\theta(x_{t-1} \mid x_t)`])
  })

  it('pairs later inline math after an ambiguous orphan dollar', async () => {
    const matches = await detect(String.raw`$unclosed_x，$\alpha_t$。`)

    expect(matches.map(({ tex }) => tex)).toEqual([String.raw`\alpha_t`])
  })

  it('pairs math next to punctuation, emphasis, parentheses and table dividers', async () => {
    const matches = await detect(String.raw`$x_t$、$x_{t-1}$ and $a$,$b$
**$E = mc^2$** and ($\alpha_t$)
| $\alpha_t$ | $1-\beta_t$ |`)

    expect(matches.map(({ tex }) => tex)).toEqual([
      'x_t',
      'x_{t-1}',
      'a',
      'b',
      'E = mc^2',
      String.raw`\alpha_t`,
      String.raw`\alpha_t`,
      String.raw`1-\beta_t`
    ])
  })

  it('accepts numbered table items after nonnumeric math but rejects adjacent amounts', async () => {
    const matches = await detect(
      String.raw`$x_0$2. $t\sim\{1,2\}$3. $\epsilon\sim\mathcal{N}(0,I)$4. $x_t=q$5. $3$4 $100$200 $10$5. `,
      {
        cols: 120
      }
    )

    expect(matches.map(({ tex }) => tex)).toEqual([
      'x_0',
      String.raw`t\sim\{1,2\}`,
      String.raw`\epsilon\sim\mathcal{N}(0,I)`,
      'x_t=q'
    ])
  })

  it('joins a hard-wrapped table cell only across its aligned continuation rail', async () => {
    const matches = await detect(
      '训练 (Training) │ 5. 把 $(x_t,\n                │ t)$ 喂给网络\n其他 (Another)  │ $y^2$'
    )

    expect(matches.map(({ tex }) => tex)).toEqual(['(x_t, t)', 'y^2'])
    expect(matches[0].tableCell).toEqual({ top: 0, bottom: 2, left: 17, right: 60 })
  })

  it('joins a formula across a hard wrap with a matching prose gutter', async () => {
    const matches = await detect(
      String.raw`  DDPM 前向估计： $x_0 = \frac{1}{\sqrt{
  \bar{\alpha}_t}}(x_t-\epsilon)$，继续。`,
      { cols: 50 }
    )

    expect(matches.map(({ tex }) => tex)).toEqual([
      String.raw`x_0 = \frac{1}{\sqrt{ \bar{\alpha}_t}}(x_t-\epsilon)`
    ])
    expect(matches[0].proseBlock).toEqual({ top: 0, bottom: 2, left: 0, right: 50 })
  })

  it('recovers the paired underscore boundaries from agy italic cells', async () => {
    const open = '\x1b[3m'
    const close = '\x1b[23m'
    const product =
      String.raw`$\bar{\alpha}` +
      open +
      String.raw`t = \prod` +
      close +
      String.raw`{s=1}^t \alpha_s$`
    const objective =
      String.raw`$\mathcal{L}` +
      open +
      String.raw`{\text{simple}}(\theta) = \mathbb{E}` +
      close +
      String.raw`{t, x_0, \epsilon}$`
    const matches = await detect(`${product}\n${objective}`, { cols: 120 })

    expect(matches.map(({ tex }) => tex)).toEqual([
      String.raw`\bar{\alpha}_t = \prod_{s=1}^t \alpha_s`,
      String.raw`\mathcal{L}_{\text{simple}}(\theta) = \mathbb{E}_{t, x_0, \epsilon}`
    ])
  })

  it('recovers either end of an agy italic run crossing math delimiters', async () => {
    const open = '\x1b[3m'
    const close = '\x1b[23m'
    const commands = String.raw`**预测 $\mu${open}\theta$ 或 $\epsilon${close}\theta(x_t, t)$**。`
    const letters = String.raw`$\bar{\alpha}${open}t$ 或 $\bar{\alpha}${close}t$`
    const matches = await detect(`${commands}\n${letters}`)

    expect(matches.map(({ tex }) => tex)).toEqual([
      String.raw`\mu_\theta`,
      String.raw`\epsilon_\theta(x_t, t)`,
      String.raw`\bar{\alpha}_t`,
      String.raw`\bar{\alpha}_t`
    ])
  })

  it('preserves whole-formula italic, spaced emphasis and unstyled math', async () => {
    const matches = await detect(
      '\x1b[3mNote: $x_t$\x1b[23m\n$a * \x1b[3mb\x1b[23m * c$\n$y_t^2$\n$a_\x1b[3m1 + b\x1b[23m_2$'
    )

    expect(matches.map(({ tex }) => tex)).toEqual(['x_t', 'a * b * c', 'y_t^2', 'a_1 + b_2'])
  })

  it('skips a bare dollar prompt and keeps math in a Markdown heading', async () => {
    const matches = await detect(
      "$ printf '$x^2$'\nuser@host % printf '$z^2$'\n# Heading with $y^2$"
    )

    expect(matches.map(({ tex }) => tex)).toEqual(['y^2'])
  })

  it('skips an indented code block and resumes math on the next paragraph', async () => {
    const matches = await detect(`Before $x^2$.

    # Example: $y^2$
    print('$z^2$')

After $w^2$.`)

    expect(matches.map(({ tex }) => tex)).toEqual(['x^2', 'w^2'])
  })

  it('keeps math inside four-space-indented nested list items after a blank line', async () => {
    const matches = await detect(`Section:

    1. Sample $x_0$ and $t \\in \\{1, \\dots, T\\}$.
    • Compress $1000$ to $20\\sim 50$.`)

    expect(matches.map(({ tex }) => tex)).toEqual([
      'x_0',
      String.raw`t \in \{1, \dots, T\}`,
      '1000',
      String.raw`20\sim 50`
    ])
  })

  it('leaves the contents of a unified diff hunk raw and resumes math after it', async () => {
    const matches = await detect(`diff --git a/notes.js b/notes.js
@@ -1,2 +1,2 @@
-const old = "$x^2$"
+const updated = "$y^2$"
 const unchanged = "$z^2$"
# Result $a^2$`)

    expect(matches.map(({ tex }) => tex)).toEqual(['a^2'])
  })

  it('seeds a diff hunk that starts before the math lookback', async () => {
    const rows = [
      '@@ -0,0 +1,25 @@',
      ...Array.from({ length: 25 }, () => '+const value = "$x^2$"'),
      '$y^2$'
    ]
    const matches = await detect(rows.join('\n'), { viewportY: 22, rows: 6 })

    expect(matches.map(({ tex }) => tex)).toEqual(['y^2'])
  })

  it.each([
    '$100 - 20 = $80',
    '$PATH',
    '${HOME}',
    '$a=$b',
    '/^a$|^b$/',
    'foo$x$',
    'user@host:~$ ls',
    'user@host:~$ echo "$x^2$"',
    "keyanhu@MacBook-Air 2026-11-26-DeepSeek % printf 'Energy: $E = mc^2$'",
    "user@host 项目 Folder # echo '$x^2$'",
    "user@host ~/repo> printf '$x^2$'",
    String.raw`PS C:\repo> echo '$x^2$'`,
    String.raw`C:\repo> echo '$x^2$'`,
    "➜ repo git:(main) printf '$x^2$'",
    "❯ echo '$x^2$'",
    '$ordinary words$',
    String.raw`\[1, 2\]`,
    String.raw`\$x^2\$ \\(x^2\\) \\[x^2\\]`,
    '$$ $$ \\(\\)'
  ])('leaves %s as terminal text', async (output) => {
    expect(await detect(output)).toEqual([])
  })

  it('skips fenced math across the lookback and resumes at the closing fence', async () => {
    const matches = await detect('```latex\n$$x^2$$\n```\n~~~tex\n$y^2$\n~~~\n$z^2$', {
      viewportY: 1,
      rows: 6
    })

    expect(matches.map(({ tex }) => tex)).toEqual(['z^2'])
  })

  it('seeds a code fence that opened before the math lookback', async () => {
    const lines = ['```python', ...Array.from({ length: 25 }, () => '$x^2$'), '```', '$y^2$']
    const matches = await detect(lines.join('\n'), { viewportY: 24, rows: 5 })

    expect(matches.map(({ tex }) => tex)).toEqual(['y^2'])
  })

  it('reserves an adjacent blank row once and excludes the cursor row', async () => {
    const matches = await detect('text\n\n$$x^2$$\n\n$$y^2$$\n', { cursorBufferRow: 5 })

    expect(matches.map(({ tex, borrowedRows }) => [tex, borrowedRows])).toEqual([
      ['x^2', { top: 1, bottom: 4 }],
      ['y^2', undefined]
    ])
  })

  it('borrows a matching empty frame row across the viewport edge', async () => {
    const [match] = await detect('│       │\n│ $$x$$ │\n┃       ┃', { viewportY: 0, rows: 1 })

    expect(match.spans.map(({ bufferRow }) => bufferRow)).toEqual([1])
    expect(match.borrowedRows).toEqual({ top: 0, bottom: 2 })
  })

  it('skips inline code with its matching backtick run', async () => {
    const matches = await detect('``` $x^2$ ` $$y^2$$ ``` and $z^2$')

    expect(matches.map(({ tex }) => tex)).toEqual(['z^2'])
  })

  it.each(['$$\nx^2', '\\[\nx^2', '\\begin{equation}\nx^2'])(
    'waits for the streaming closer of %s',
    async (output) => {
      expect(await detect(output)).toEqual([])
    }
  )

  it('leaves a block raw when the cursor overlaps any of its rows', async () => {
    const matches = await detect('$$\nx^2\n$$\n$y^2$', { cursorBufferRow: 1 })

    expect(matches.map(({ tex }) => tex)).toEqual(['y^2'])
  })

  it('projects completed formulas behind an active cursor and protects its adjacent formula', async () => {
    const matches = await detect('x $q^2$ ok $r^2$', { cursorBufferRow: 0, cursorCol: 16 })

    expect(matches.map(({ tex }) => tex)).toEqual(['q^2'])
  })

  it('keeps a TUI input prompt raw even after its formula closes', async () => {
    const matches = await detect('❯ $q^2$ with a suffix', { cursorBufferRow: 0, cursorCol: 20 })

    expect(matches).toEqual([])
  })

  it('skips an overlong formula without consuming later math', async () => {
    const matches = await detect(`$$${'x'.repeat(4_001)}$$\n$y^2$`, { cols: 160, rows: 27 })

    expect(matches.map(({ tex }) => tex)).toEqual(['y^2'])
  })
})
