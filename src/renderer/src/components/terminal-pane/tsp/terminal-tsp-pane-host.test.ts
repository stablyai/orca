// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/headless'
import { TerminalTspPaneHost, type TerminalTspPaneHostDeps } from './terminal-tsp-pane-host'

const HELLO = JSON.stringify({ q: 'hello', v: [1], app: 'omp', features: [] })
const HELLO_THEN_DA1 = `\x1b_tsp;q;${HELLO}\x1b\\\x1b[c`
const OPEN_SURFACE = `\x1b_tsp;o;${JSON.stringify({ id: 's1', mode: 'inline' })}\x1b\\`

function write(terminal: Terminal, data: string): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  terminal.write(data, resolve)
  return promise
}

function setup(overrides: Partial<TerminalTspPaneHostDeps> = {}) {
  const terminal = new Terminal({ cols: 100, rows: 30, allowProposedApi: true })
  const order: string[] = []
  // Stands in for the pane's DA1 owner, registered before the TSP host like installPaneCapabilityReplies.
  terminal.parser.registerCsiHandler({ final: 'c' }, () => {
    order.push('da1')
    return true
  })
  const enabled = { value: true }
  const replaying = { value: false }
  const canReply = { value: true }
  const events: string[] = []
  const host = new TerminalTspPaneHost({
    terminal: {
      get cols() {
        return terminal.cols
      },
      options: terminal.options,
      parser: terminal.parser,
      onResize: terminal.onResize,
      dimensions: undefined
    },
    sendReply: (data) => {
      order.push(data.startsWith('\x1b_tsp;r;{"r":"hello"') ? 'hello' : data)
      return true
    },
    sendEvent: (data) => {
      events.push(data)
      return true
    },
    canReply: () => canReply.value,
    isReplaying: () => replaying.value,
    isVisible: () => true,
    replyEncoding: 'apc',
    isEnabled: () => enabled.value,
    ...overrides
  })
  return { terminal, host, order, events, replaying, canReply, enabled }
}

describe('TerminalTspPaneHost', () => {
  it('answers hello before the DA1 that follows it in the same chunk', async () => {
    const { terminal, order } = setup()
    await write(terminal, HELLO_THEN_DA1)
    expect(order).toEqual(['hello', 'da1'])
  })

  it('answers nothing while the setting is off, so the program falls back to rows', async () => {
    const { terminal, order, host } = setup({ isEnabled: () => false })
    await write(terminal, `${HELLO_THEN_DA1}${OPEN_SURFACE}`)
    expect(order).toEqual(['da1'])
    expect(host.session.hasLiveSurface()).toBe(false)
  })

  it('never answers replayed or non-owned hellos', async () => {
    const harness = setup()
    harness.replaying.value = true
    await write(harness.terminal, HELLO_THEN_DA1)
    harness.replaying.value = false
    harness.canReply.value = false
    await write(harness.terminal, HELLO_THEN_DA1)
    expect(harness.order).toEqual(['da1', 'da1'])
  })

  it('keeps a running program when the setting turns off, and only gates the next one', async () => {
    const { terminal, order, host, enabled } = setup()
    await write(terminal, `\x1b_tsp;q;${HELLO}\x1b\\${OPEN_SURFACE}`)
    enabled.value = false
    // The running program keeps its surface.
    await write(terminal, OPEN_SURFACE)
    expect(host.session.hasLiveSurface()).toBe(true)
    // A hello marks a successor program, even before any reset: it is not answered and the old surface goes.
    await write(terminal, `${HELLO_THEN_DA1}${OPEN_SURFACE}`)
    expect(order).toEqual(['hello', 'da1'])
    expect(host.session.hasLiveSurface()).toBe(false)
    enabled.value = true
    await write(terminal, HELLO_THEN_DA1)
    expect(order).toEqual(['hello', 'da1', 'hello', 'da1'])
  })

  it('refuses a successor hello however it is spelled, chunked or versioned while the setting is off', async () => {
    const successors = [
      // JSON escape for the `l`s.
      `\x1b_tsp;q;{"q":"he\\u006c\\u006co","v":[1]}\x1b\\`,
      // Split across two chunks, so neither part names hello.
      `\x1b_tsp;q;c=h;m=1;{"q":"hel\x1b\\\x1b_tsp;q;c=h;lo","v":[1]}\x1b\\`,
      // A protocol version this host does not speak.
      `\x1b_tsp;q;{"q":"hello","v":[2]}\x1b\\`
    ]
    for (const successor of successors) {
      const { terminal, order, host, enabled } = setup()
      await write(terminal, `\x1b_tsp;q;${HELLO}\x1b\\${OPEN_SURFACE}`)
      enabled.value = false
      await write(terminal, `${successor}\x1b[c`)
      expect(order).toEqual(['hello', 'da1'])
      expect(host.session.hasLiveSurface()).toBe(false)
      expect(host.session.getProgram()).toBeNull()
    }
  })

  it('drops the surfaces on RIS, the next prompt and PTY exit', async () => {
    const { terminal, host } = setup()
    const open = (): Promise<void> => write(terminal, `\x1b_tsp;q;${HELLO}\x1b\\${OPEN_SURFACE}`)
    await open()
    await write(terminal, '\x1bc')
    expect(host.session.hasLiveSurface()).toBe(false)
    await open()
    host.handlePromptStart()
    expect(host.session.hasLiveSurface()).toBe(false)
    await open()
    host.handlePtyExit()
    expect(host.session.hasLiveSurface()).toBe(false)
  })

  it('asks the program to resync after a reveal, once its restore replay has drained', async () => {
    const harness = setup()
    await write(harness.terminal, `\x1b_tsp;q;${HELLO}\x1b\\${OPEN_SURFACE}`)
    // xterm's write loop needs real timers, so fake them only after the program's bytes are parsed.
    vi.useFakeTimers()
    harness.replaying.value = true
    harness.host.noteVisibilityResume()
    vi.advanceTimersByTime(1000)
    expect(harness.events.some((data) => data.includes('"ev":"error"'))).toBe(false)
    harness.replaying.value = false
    vi.advanceTimersByTime(300)
    vi.useRealTimers()
    const resyncs = harness.events.filter((data) => data.includes('"ev":"error"'))
    expect(resyncs).toHaveLength(1)
    expect(resyncs[0]).not.toContain('"sf"')
  })
})
