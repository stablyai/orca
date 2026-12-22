// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { SearchAddon } from '@xterm/addon-search'
import { safeFind } from './terminal-search-safe-find'
import { buildTerminalSearchOptions } from './terminal-search-options'

const durations = 'GET /api 125ms\r\nGET /docs 423ms\r\n$ '

it.each([
  { name: 'greedy pattern', output: durations, pattern: '[0-9]+ms' },
  { name: 'zero-length-capable pattern', output: durations, pattern: '(?:[0-9]+ms)?' },
  {
    name: 'whole-word matching',
    output: 'GET /api ax 125ms 777msx\r\nGET /docs ax 423ms 555msx\r\n$ ',
    pattern: '(?:x )?[0-9]+ms',
    wholeWord: true
  },
  { name: 'wrapped matches', output: durations, pattern: '[0-9]+ms', cols: 11 }
])('keeps selection and result index in sync for $name', async (testCase) => {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm only calls measureText on this stub.
    { measureText: () => ({ width: 9 }) } as unknown as CanvasRenderingContext2D
  )
  const container = document.body.appendChild(document.createElement('div'))
  const terminal = new Terminal({ allowProposedApi: true, cols: testCase.cols ?? 80, rows: 8 })
  onTestFinished(() => {
    terminal.dispose()
    container.remove()
    canvas.mockRestore()
  })
  terminal.open(container)
  await new Promise<void>((resolve) => terminal.write(testCase.output, resolve))

  const searchAddon = new SearchAddon()
  terminal.loadAddon(searchAddon)
  let resultIndex: number | undefined
  searchAddon.onDidChangeResults((event) => {
    resultIndex = event.resultIndex
  })

  const actions = ['findNext', 'findNext', 'findPrevious', 'findPrevious'] as const
  const selections = actions.map((action, index) => {
    const options = buildTerminalSearchOptions({
      caseSensitive: false,
      regex: true,
      incremental: index === 0
    })
    safeFind((term, searchOptions) => searchAddon[action](term, searchOptions), testCase.pattern, {
      ...options,
      wholeWord: testCase.wholeWord
    })
    return [terminal.getSelection(), resultIndex]
  })

  expect(selections).toEqual([
    ['125ms', 0],
    ['423ms', 1],
    ['125ms', 0],
    ['423ms', 1]
  ])
})
