// @vitest-environment happy-dom

import { SearchAddon } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SEARCH_DECORATIONS = {
  matchBackground: '#5c4a00',
  matchBorder: '#5c4a00',
  matchOverviewRuler: '#ffcc00',
  activeMatchBackground: '#c4580e',
  activeMatchBorder: '#ffcf6b',
  activeMatchColorOverviewRuler: '#ff9900'
} as const

async function writeAndFlush(terminal: Terminal, data: string): Promise<void> {
  terminal.write(data)
  await vi.advanceTimersByTimeAsync(1_000)
}

describe('terminal search refresh after output', () => {
  let terminal: Terminal
  let search: SearchAddon

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      const context: CanvasRenderingContext2D = Object.create(null)
      context.measureText = () => Object.assign(Object.create(null), { width: 10 })
      return context
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    terminal = new Terminal()
    terminal.open(container)
    search = new SearchAddon()
    terminal.loadAddon(search)
    await writeAndFlush(terminal, 'needle one\r\nplain text\r\n')
    search.findNext('needle', { decorations: SEARCH_DECORATIONS })
  })

  afterEach(() => {
    terminal.dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('keeps a selection the user made while search is open', async () => {
    expect(terminal.getSelection()).toBe('needle')

    terminal.select(0, 1, 5)
    await writeAndFlush(terminal, 'needle two\r\n')

    expect(terminal.getSelection()).toBe('plain')
  })

  it('counts matches that arrive while the user holds a selection', async () => {
    const resultCounts: number[] = []
    search.onDidChangeResults(({ resultCount }) => resultCounts.push(resultCount))
    terminal.select(0, 1, 5)

    await writeAndFlush(terminal, 'needle two\r\n')

    expect(resultCounts).toEqual([2])
    expect(terminal.getSelection()).toBe('plain')
  })

  it('reports the first arriving match without replacing the user selection', async () => {
    const results: { resultIndex: number; resultCount: number }[] = []
    search.onDidChangeResults((event) => results.push(event))
    search.findNext('arrival', { decorations: SEARCH_DECORATIONS })
    expect(results.at(-1)).toEqual({ resultIndex: -1, resultCount: 0 })
    terminal.select(0, 1, 5)

    await writeAndFlush(terminal, 'arrival\r\n')

    expect(results.at(-1)).toEqual({ resultIndex: 0, resultCount: 1 })
    expect(terminal.getSelection()).toBe('plain')
  })

  it('drops a pending refresh after a find without decorations', async () => {
    terminal.write('needle two\r\n')
    await vi.advanceTimersByTimeAsync(50)
    search.findNext('needle')
    terminal.select(0, 1, 5)

    await vi.advanceTimersByTimeAsync(1_000)

    expect(terminal.getSelection()).toBe('plain')
  })

  it('keeps the active match when output trims a row above separated matches', async () => {
    terminal.reset()
    terminal.resize(80, 2)
    terminal.options.scrollback = 3
    await writeAndFlush(terminal, 'header\r\nneedle first\r\nplain text\r\nneedle second\r\ntail')
    const results: { resultIndex: number; resultCount: number }[] = []
    search.onDidChangeResults((event) => results.push(event))
    search.findNext('needle', { decorations: SEARCH_DECORATIONS, incremental: true })
    expect(results.at(-1)).toEqual({ resultIndex: 0, resultCount: 2 })
    terminal.select(0, 2, 5)
    await writeAndFlush(terminal, '\r\nmore')
    expect(results.at(-1)).toEqual({ resultIndex: 0, resultCount: 2 })
    expect(terminal.getSelection()).toBe('plain')
  })

  it('leaves the selection empty after the user clears it', async () => {
    terminal.clearSelection()

    await writeAndFlush(terminal, 'needle two\r\n')

    expect(terminal.getSelection()).toBe('')
  })

  it('stops refreshing after a refresh fails on a match beyond the narrowed alternate buffer', async () => {
    await writeAndFlush(terminal, `\x1b[?1049h\x1b[Hplain\r\n${'A'.repeat(60)}needle\r\n`)
    search.findNext('needle', { decorations: SEARCH_DECORATIONS })
    terminal.select(0, 0, 5)
    terminal.resize(40, 24)
    await expect(vi.advanceTimersByTimeAsync(1_000)).rejects.toThrow('positive integers')
    const markerCount = terminal.markers.length

    for (const output of ['one', 'two', 'three']) {
      await writeAndFlush(terminal, output)
    }

    expect(terminal.markers.length).toBe(markerCount)
    expect(terminal.getSelection()).toBe('plain')
  })

  it.each([65, 75])(
    'retains the search selection when a resize reflows %s leading cells',
    async (length) => {
      terminal.reset()
      await writeAndFlush(terminal, `${'A'.repeat(length)}needle\r\n`)
      search.findNext('needle', { decorations: SEARCH_DECORATIONS, incremental: true })
      expect(terminal.getSelection()).toBe('needle')
      terminal.resize(60, 24)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(terminal.getSelection()).toBe('needle')
    }
  )
})
