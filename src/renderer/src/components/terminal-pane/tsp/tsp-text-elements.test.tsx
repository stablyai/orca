// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderTspFixture } from './tsp-static-document.test-fixture'
import { TSP_TEXT_ELEMENTS } from './tsp-text-elements'
import { settleCarriageControls } from './TspAnsiText'
import { tspDiffRowsFromHunks, tspDiffRowsFromText } from './tsp-diff-rows'
import { TspChildren } from './TspNodeView'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import { TspPreviewExpandedContext } from './use-tsp-disclosure'

// A folded tool card's body: previews clamp inside it.
const ELEMENTS = {
  ...TSP_TEXT_ELEMENTS,
  folded: ({ node }: { node: TspDocNode }) => (
    <TspPreviewExpandedContext.Provider value={false}>
      <TspChildren node={node} />
    </TspPreviewExpandedContext.Provider>
  )
}

describe('TSP text elements', () => {
  it('prefers spans over text and keeps nowrap text on one line', () => {
    const { container } = renderTspFixture(
      {
        id: 't',
        k: 'text',
        p: { text: 'ignored', spans: [{ t: 'omp', s: 'strong' }], wrap: 'none', tone: 'error' }
      },
      TSP_TEXT_ELEMENTS
    )
    const text = container.querySelector('[data-tsp-id="t"]')
    expect(text?.textContent).toBe('omp')
    expect(text?.className).toContain('text-destructive')
    expect(text?.querySelector('.whitespace-pre')).toBeTruthy()
  })

  it('draws nothing for a cost readout that is only its icon', () => {
    const { container } = renderTspFixture(
      {
        id: 'root',
        k: 'folded',
        c: [
          {
            id: 'idle',
            k: 'text',
            p: { role: 'omp.composer.usage', spans: [{ t: '\u{f067a}', s: 'icon' }] }
          },
          {
            id: 'paid',
            k: 'text',
            p: { role: 'omp.composer.usage', spans: [{ t: '\u{f067a}', s: 'icon' }, { t: '0.22' }] }
          }
        ]
      },
      ELEMENTS
    )
    expect(container.querySelector('[data-tsp-id="idle"]')).toBeNull()
    expect(container.querySelector('[data-tsp-id="paid"]')?.textContent).toBe('0.22')
  })

  it('renders streamed markdown with tables and code', () => {
    const { container } = renderTspFixture(
      {
        id: 'md',
        k: 'md',
        p: {
          text: '## Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```python\nprint(1)\n```',
          stream: true
        }
      },
      TSP_TEXT_ELEMENTS
    )
    expect(container.querySelector('h2')?.textContent).toBe('Title')
    expect(container.querySelector('table')).toBeTruthy()
    expect(container.querySelector('pre')?.textContent).toContain('print(1)')
  })

  it('numbers code lines from start, marks lines and expands a preview clamp', () => {
    const { container } = renderTspFixture(
      {
        id: 'f',
        k: 'folded',
        c: [
          {
            id: 'c',
            k: 'code',
            p: {
              text: 'a\nb\nc\nd',
              start: 10,
              numbers: true,
              preview: { lines: 2 },
              marks: [{ line: 11, tone: 'error' }]
            }
          }
        ]
      },
      ELEMENTS
    )
    expect(container.querySelector('code')?.textContent).toBe('a\nb')
    expect(container.querySelector('[data-tsp-id="c"]')?.hasAttribute('data-tsp-clamped')).toBe(
      true
    )
    expect(container.textContent).toContain('10')
    expect(container.querySelector('.bg-destructive')).toBeTruthy()
    fireEvent.click(screen.getByText('2 more lines'))
    expect(container.querySelector('code')?.textContent).toBe('a\nb\nc\nd')
    expect(container.querySelector('[data-tsp-id="c"]')?.hasAttribute('data-tsp-clamped')).toBe(
      false
    )
  })

  it('folds code line runs until the fold row is clicked', () => {
    const { container } = renderTspFixture(
      { id: 'c', k: 'code', p: { text: 'one\ntwo\nthree\nfour', folds: [{ from: 2, to: 3 }] } },
      TSP_TEXT_ELEMENTS
    )
    expect(container.textContent).not.toContain('two')
    fireEvent.click(screen.getByText('… [lines 2-3]'))
    expect(container.textContent).toContain('two')
  })

  it('draws a fold row when the line numbers skip the fold start', () => {
    const { container } = renderTspFixture(
      { id: 'c', k: 'code', p: { text: 'a\nb\nc', nums: [1, 3, 5], folds: [{ from: 2, to: 4 }] } },
      TSP_TEXT_ELEMENTS
    )
    expect(container.textContent).not.toContain('b')
    fireEvent.click(screen.getByText('… [lines 2-4]'))
    expect(container.textContent).toContain('b')
  })

  it('keeps hunk lines that look like file headers', () => {
    expect(tspDiffRowsFromText('@@ -1 +1 @@\n--- heading\n+++ heading')).toEqual([
      { kind: 'del', text: '-- heading', line: 1 },
      { kind: 'add', text: '++ heading', line: 1 }
    ])
  })

  it('cuts truncated text at the requested side', () => {
    const { container } = renderTspFixture(
      {
        id: 'root',
        k: 'col',
        c: [
          { id: 's', k: 'text', p: { text: 'src/routes/users.ts', truncate: 'start' } },
          { id: 'm', k: 'text', p: { text: 'src/routes/posts.ts', truncate: 'middle' } }
        ]
      },
      TSP_TEXT_ELEMENTS
    )
    expect(container.querySelector('[data-tsp-id="s"] [dir="rtl"]')?.textContent).toBe(
      'src/routes/users.ts'
    )
    expect(container.querySelector('[data-tsp-id="m"]')?.getAttribute('title')).toBe(
      'src/routes/posts.ts'
    )
  })

  it('reads unified diffs with per-side line numbers and hunk gaps', () => {
    expect(
      tspDiffRowsFromText(
        '--- a/x\n+++ b/x\n@@ -3,2 +3,3 @@\n keep\n-old\n+new\n+more\n@@ -20 +21 @@\n-tail'
      )
    ).toEqual([
      { kind: 'context', text: 'keep', line: 3 },
      { kind: 'del', text: 'old', line: 4 },
      { kind: 'add', text: 'new', line: 4 },
      { kind: 'add', text: 'more', line: 5 },
      { kind: 'gap' },
      { kind: 'del', text: 'tail', line: 20 }
    ])
    expect(
      tspDiffRowsFromHunks([{ oldStart: 7, newStart: 8, lines: ['-a', '+b'] }, 'junk'])
    ).toEqual([
      { kind: 'del', text: 'a', line: 7 },
      { kind: 'add', text: 'b', line: 8 }
    ])
  })

  it('draws diff hunks with added and removed tints', () => {
    const { container } = renderTspFixture(
      {
        id: 'd',
        k: 'diff',
        p: { hunks: [{ oldStart: 1, newStart: 1, lines: [' same', '-gone', '+here'] }] }
      },
      TSP_TEXT_ELEMENTS
    )
    expect(container.querySelector('.text-chat-diff-removed')?.textContent).toContain('gone')
    expect(container.querySelector('.text-chat-diff-added')?.textContent).toContain('here')
  })

  it('draws ANSI colours and settles carriage returns like a terminal', () => {
    expect(settleCarriageControls('10%\r50%\r100%\nab\bc')).toBe('100%\nac')
    expect(settleCarriageControls('\u001b[31m10%\r50%\u001b[0m')).toBe('\u001b[31m50%\u001b[0m')
    const { container } = renderTspFixture(
      {
        id: 'f',
        k: 'folded',
        c: [{ id: 'a', k: 'ansi', p: { text: '\u001b[1mbold\u001b[0m ok', preview: { lines: 3 } } }]
      },
      ELEMENTS
    )
    const pre = container.querySelector<HTMLElement>('[data-tsp-id="a"]')
    expect(pre?.textContent).toBe('bold ok')
    expect(pre?.querySelector('span')?.style.fontWeight).toBe('600')
    expect(pre?.style.maxHeight).toContain('3lh')
    // One line fits the three-line preview: nothing is cut off.
    expect(pre?.hasAttribute('data-tsp-clamped')).toBe(false)
  })
})
