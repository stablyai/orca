// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { Terminal } from '@xterm/headless'
import { TerminalTspPaneHost } from './terminal-tsp-pane-host'
import { registerTspPaneHost, useTspCoveredPaneIds } from './tsp-pane-host-registry'

const HELLO = JSON.stringify({ q: 'hello', v: [1], app: 'omp', features: [] })
const OPEN = JSON.stringify({ id: 's1', mode: 'inline' })

function write(terminal: Terminal, data: string): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  terminal.write(data, resolve)
  return promise
}

function makeHost(terminal: Terminal): TerminalTspPaneHost {
  return new TerminalTspPaneHost({
    terminal: {
      cols: terminal.cols,
      options: terminal.options,
      parser: terminal.parser,
      onResize: terminal.onResize,
      dimensions: undefined
    },
    sendReply: () => true,
    sendEvent: () => true,
    canReply: () => true,
    isReplaying: () => false,
    isVisible: () => true,
    replyEncoding: 'apc',
    isEnabled: () => true
  })
}

describe('useTspCoveredPaneIds', () => {
  it('lists a pane while its program has a live surface, including hosts installed after mount', async () => {
    const terminal = new Terminal({ allowProposedApi: true })
    const panes = [{ id: 7, terminal }]
    const { result } = renderHook(() => useTspCoveredPaneIds(panes))
    expect(result.current.size).toBe(0)

    const host = makeHost(terminal)
    let unregister = (): void => {}
    act(() => {
      unregister = registerTspPaneHost(terminal, host)
    })
    await act(() => write(terminal, `\x1b_tsp;q;${HELLO}\x1b\\\x1b_tsp;o;${OPEN}\x1b\\`))
    expect([...result.current]).toEqual([7])

    act(() => host.handlePtyExit())
    expect(result.current.size).toBe(0)
    unregister()
    host.dispose()
  })
})
