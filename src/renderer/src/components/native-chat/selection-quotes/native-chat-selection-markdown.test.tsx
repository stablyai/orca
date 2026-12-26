// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { NATIVE_CHAT_SECRET_PROPS } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { nativeChatRangeMarkdown } from './native-chat-selection-markdown'

afterEach(cleanup)

function draw(content: string): HTMLElement {
  return render(
    <NativeChatMarkdown
      content={content}
      variant="document"
      renderCodeBlock={NativeChatCodeBlock}
      renderMermaid={false}
    />
  ).container
}

/** Selects from the first `from` through the first `to` after it, as a drag over those words does. */
function copy(root: HTMLElement, from: string, to = from): string | null {
  const range = document.createRange()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let started = false
  while (walker.nextNode()) {
    const text = walker.currentNode
    if (!(text instanceof Text)) {
      continue
    }
    const startAt = started ? 0 : text.data.indexOf(from)
    if (startAt === -1) {
      continue
    }
    if (!started) {
      range.setStart(text, startAt)
      started = true
    }
    const endAt = text.data.indexOf(to, startAt)
    if (endAt !== -1) {
      range.setEnd(text, endAt + to.length)
      return nativeChatRangeMarkdown(range, root)
    }
  }
  throw new Error(`No text from "${from}" to "${to}"`)
}

function copyAll(root: HTMLElement): string | null {
  const range = document.createRange()
  range.selectNodeContents(root)
  return nativeChatRangeMarkdown(range, root)
}

const REPLY = `## Fix for snake_case_name

Set **max_retries** to \`3\`, *not* ~~5~~.
Then read [the docs](https://example.com/a_b).

1. Install
2. Run:
   - build
   - test
3. Ship

- [x] done
- [ ] open

> Quoted line

\`\`\`ts
const a_b = [1, 2]

run(a_b)
\`\`\`

| Name | Count |
| :--- | ----: |
| one  |     1 |
| two  |     2 |

Area $x_1^2$ and https://example.com/x_y end`

describe('nativeChatRangeMarkdown', () => {
  it('gives a whole reply back as its source', () => {
    expect(copyAll(draw(REPLY))).toBe(REPLY)
  })

  it('keeps the fence and language of a partly selected code block', () => {
    expect(copy(draw(REPLY), 'run(', 'a_b)')).toBe('```ts\nrun(a_b)\n```')
  })

  it('keeps list numbers and nesting from the middle of a list', () => {
    expect(copy(draw(REPLY), 'Run', 'Ship')).toBe('2. Run:\n   - build\n   - test\n3. Ship')
  })

  it('keeps list numbers that are not consecutive', () => {
    const source = '1. one\n3. three\n5. [x] five\n4. four'
    expect(copyAll(draw(source))).toBe(source)
  })

  it('keeps inline marks but no block marker for a phrase', () => {
    const root = draw('- Use **bold words** here\n- Next\n\n## Long heading')
    expect(copy(root, 'bold')).toBe('**bold**')
    expect(copy(root, 'Use', 'here')).toBe('- Use **bold words** here')
    expect(copy(root, 'Long')).toBe('Long')
    expect(copy(root, 'Long heading')).toBe('## Long heading')
  })

  it('keeps table columns when the selection starts inside a row', () => {
    expect(copy(draw(REPLY), 'one')).toBe('one')
    expect(copy(draw('| A | B |\n| - | - |\n| c | d |\n| e | f |'), 'd', 'e')).toBe(
      '|   | d |\n| - | - |\n| e |   |'
    )
  })

  it('keeps a pipe in an address from ending its table cell', () => {
    const source = '| A |\n| - |\n| [https://example.com/a\\|b](https://example.com/a\\|b) |'
    expect(copyAll(draw(source))).toContain(
      '| [https://example.com/a\\|b](https://example.com/a%7Cb) |'
    )
  })

  it('does not reach into the block a triple click ends at', () => {
    const root = draw('First\n\n- item')
    const range = document.createRange()
    range.setStart(root.querySelector('p')!, 0)
    range.setEnd(root.querySelector('li')!, 0)
    expect(nativeChatRangeMarkdown(range, root)).toBe('First')
  })

  it('escapes text that would otherwise become markup', () => {
    expect(copyAll(draw('\\*literal\\* and \\# not'))).toBe('\\*literal\\* and # not')
    expect(copyAll(draw('\\~\\~kept\\~\\~'))).toBe('\\~\\~kept\\~\\~')
  })

  it('leaves versions, home paths and approximations unescaped', () => {
    const text = 'About ~5 min with react@18.2.0'
    expect(copyAll(draw(text))).toBe(text)
    expect(copyAll(draw('See ~/.config & more'))).toBe('See ~/.config & more')
  })

  it('gives the source of a formula selected from inside', () => {
    const root = draw('Area $x_1^2$ end')
    // KaTeX loads lazily, so draw the half of its output that shows.
    root.querySelector('[data-math-source]')!.innerHTML =
      '<span class="katex"><span class="katex-html" aria-hidden="true">xyz</span></span>'
    expect(copy(root, 'xyz')).toBe('$x_1^2$')
  })

  it('keeps the source of an HTML block that shows its preview', () => {
    const source = '```html\n<!doctype html>\n<p>Hi</p>\n```'
    const root = draw(`Before\n\n${source}\n\nAfter`)
    root.querySelector('pre')!.hidden = true
    expect(copy(root, 'Before', 'After')).toBe(`Before\n\n${source}\n\nAfter`)
  })

  it('copies a diagram once when Find shows its source under it', () => {
    const source = '```mermaid\ngraph TD\n  A --> B\n```'
    const root = draw(`Before\n\n${source}\n\nAfter`)
    // The drawn diagram needs a real browser, so stand in for it above its source.
    const diagram = document.createElement('div')
    diagram.setAttribute('data-mermaid-source', 'graph TD\n  A --> B')
    diagram.innerHTML = '<svg></svg>'
    root.querySelector('[data-native-chat-code-block]')!.before(diagram)
    expect(copy(root, 'Before', 'After')).toBe(`Before\n\n${source}\n\nAfter`)
    expect(copy(root, 'graph', 'B')).toBe(source)
  })

  it('gives the source of a diagram selected from inside a label', () => {
    const root = draw('Before\n\nAfter')
    const diagram = document.createElement('div')
    diagram.setAttribute('data-mermaid-source', 'graph TD\n  A --> B')
    diagram.innerHTML = '<svg><text>Label</text></svg>'
    root.querySelector('p')!.after(diagram)
    const source = '```mermaid\ngraph TD\n  A --> B\n```'
    expect(copy(root, 'Label')).toBe(source)
    expect(copy(root, 'Label', 'After')).toBe(`${source}\n\nAfter`)
    diagram.setAttribute('aria-hidden', 'true')
    expect(copy(root, 'Label')).toBeNull()
  })

  it('leaves out text directly inside a closed disclosure', () => {
    const root = draw('before\n\n<details><summary>Closed</summary>hidden body</details>\n\nafter')
    expect(copy(root, 'before', 'after')).toContain('Closed')
    expect(copy(root, 'before', 'after')).not.toContain('hidden body')
    root.querySelector('details')!.open = true
    expect(copy(root, 'before', 'after')).toContain('hidden body')
  })

  it('restores callouts and authored file links', () => {
    expect(copyAll(draw('> [!NOTE]\n> Careful'))).toBe('> [!NOTE]\n> Careful')
    expect(copyAll(draw('See [config](file:///repo/a.ts#L3)'))).toContain('](/repo/a.ts:3)')
  })

  it('gives images back as written, drawn or not, without the previews the chat adds', () => {
    const source = [
      'Start ![Alt text](https://example.com/image.png) then',
      '[![Badge](https://example.com/b.png)](https://example.com/go) then',
      '![Local](./a.png) and [pic](./b.png)'
    ].join(' ')
    expect(copyAll(draw(`${source} end`))).toBe(`${source} end`)
    const linked = 'See [pic](file:///repo/b.png) here'
    expect(copyAll(draw(`${linked}\n\nend`))).toBe('See [pic](/repo/b.png) here\n\nend')
  })

  it('keeps an image that is not drawn yet at either edge of the selection', () => {
    const image = '![Alt text](https://example.com/image.png)'
    expect(copyAll(draw(image))).toBe(image)
    expect(copyAll(draw(`${image}\n\ntext\n\n${image}`))).toBe(`${image}\n\ntext\n\n${image}`)
    expect(copy(draw(`before\n\n${image}\n\ntext`), 'before')).toBe('before')
  })

  it('leaves out an image inside a closed disclosure', () => {
    const image = '![Secret plan](https://example.com/plan.png)'
    const root = draw(`before\n\n${image}\n\nafter`)
    const paragraph = root.querySelectorAll('p')[1]
    const details = document.createElement('details')
    details.innerHTML = '<summary>Closed</summary>'
    details.append(...paragraph.childNodes)
    paragraph.replaceWith(details)
    expect(copyAll(root)).not.toContain('plan')
    const range = document.createRange()
    range.setStart(details, 1)
    range.setEnd(details, details.childNodes.length)
    expect(nativeChatRangeMarkdown(range, root)).toBeNull()
    details.open = true
    expect(copyAll(root)).toContain(image)
  })

  it('does not read the rows of a table nested in a closed disclosure', () => {
    const root = draw(
      '<table><tr><td>shown<details><summary>Closed</summary><table><tr><td><img src="https://example.com/hidden.png" alt="hidden"></td></tr></table></details></td></tr><tr><td>last</td></tr></table>'
    )
    expect(root.querySelectorAll('table')).toHaveLength(2)
    expect(copyAll(root)).toContain('shown')
    expect(copyAll(root)).not.toContain('hidden')
  })

  it('gives footnotes back as references and definitions', () => {
    const source =
      'One[^1] two[^my_note] one[^1]\n\n[^1]: First *note*.\n\n[^my_note]: Second.\n\n    More.'
    expect(copyAll(draw(source))).toBe(source)
  })

  it('keeps addresses and ampersands free of needless escapes', () => {
    const source =
      'AT&T [a](https://example.com/M_(d)?q=x+y&lang=en) \\&copy; [b](https://e.com/\\&lt;)'
    expect(copyAll(draw(source))).toBe(source)
  })

  it('leaves out the turn status between messages', () => {
    const { container } = render(
      <div>
        <NativeChatMarkdown content="question" variant="document" />
        <div data-native-chat-turn-status="settled">Worked for 7s</div>
        <NativeChatMarkdown content="answer" variant="document" />
      </div>
    )
    expect(copy(container, 'question', 'answer')).toBe('question\n\nanswer')
  })

  it('keeps the line breaks of plain text between replies', () => {
    const { container } = render(
      <div>
        <NativeChatMarkdown content="before" variant="document" />
        <div style={{ whiteSpace: 'pre-wrap' }}>{'line one\nline two'}</div>
        <NativeChatMarkdown content="after" variant="document" />
      </div>
    )
    expect(copy(container, 'before', 'after')).toBe('before\n\nline one\nline two\n\nafter')
  })

  it('never copies a secret, and offers nothing outside chat Markdown', () => {
    const { container } = render(
      <div>
        <NativeChatMarkdown content="before" variant="document" />
        <div {...NATIVE_CHAT_SECRET_PROPS}>hunter2</div>
        <NativeChatMarkdown content="after" variant="document" />
        <p>tool output</p>
      </div>
    )
    expect(copy(container, 'before', 'after')).toBe('before\n\nafter')
    expect(copy(container, 'hunter2')).toBeNull()
    expect(copy(container, 'tool output')).toBeNull()
  })
})
