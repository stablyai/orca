import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createOpenCodeAgentRowScanner,
  OPENCODE_MODEL_ROW_WAIT_MS
} from './opencode-agent-row-scanner'

const START = '\x1b[?1049h\x1b[?2004h\x1b[?25h'
const BOX = '\x1b[20;1H\u2579'
const row = (text: string) => `\x1b[19;1H${text}`
const FALLBACK = 'Build \u00b7 DeepSeek V4.1 Flash \u00b7 Default / OpenCode \u00b7 max'
const CONFIGURED = 'Build \u00b7 DeepSeek V4.1 Flash \u00b7 OpenCode Go \u00b7 max'

describe('createOpenCodeAgentRowScanner', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not settle a painted row that names another provider', () => {
    const scanner = createOpenCodeAgentRowScanner({ expectedProvider: 'OpenCode Go' })
    scanner.observe(START)
    scanner.observe(BOX)
    const fallback = scanner.observe(row(FALLBACK))

    expect(fallback.ready).toBe(false)
    expect(fallback.readyAfterMs).toBeGreaterThan(0)
  })

  it('settles once the row names the configured provider', () => {
    const scanner = createOpenCodeAgentRowScanner({ expectedProvider: 'OpenCode Go' })
    scanner.observe(START)
    scanner.observe(BOX)
    scanner.observe(row(FALLBACK))

    expect(scanner.observe(row(CONFIGURED)).ready).toBe(true)
  })

  it('keeps the pre-existing behavior when no provider is named', () => {
    const scanner = createOpenCodeAgentRowScanner()
    scanner.observe(START)
    scanner.observe(BOX)

    const fallback = scanner.observe(row(FALLBACK))
    expect(fallback.ready).toBe(true)
    expect(fallback.readyAfterMs).toBeNull()
  })

  it('bounds the provider wait so a row without the label still settles', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const scanner = createOpenCodeAgentRowScanner({ expectedProvider: 'OpenCode Go' })
    scanner.observe(START)
    scanner.observe(BOX)
    const fallback = scanner.observe(row(FALLBACK))
    expect(fallback.readyAfterMs).toBe(OPENCODE_MODEL_ROW_WAIT_MS)

    vi.advanceTimersByTime(OPENCODE_MODEL_ROW_WAIT_MS)
    expect(scanner.observe('').readyAfterMs).toBe(0)
  })
})
