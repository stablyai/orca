import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPtyOutputProcessor } from './pty-output-processor'
import { createPtyOutputTitleObserver } from './pty-output-title-observer'

describe('createPtyOutputTitleObserver stale working title', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function createObserver() {
    const onTitleChange = vi.fn()
    const onAgentBecameIdle = vi.fn()
    const observer = createPtyOutputTitleObserver({ onTitleChange, onAgentBecameIdle })
    observer.processObservedTitles(['◐ Claude Code'], 'none', false)
    onTitleChange.mockClear()
    return { observer, onTitleChange, onAgentBecameIdle }
  }

  it('tags the timer-cleared title and idle edge as stale expiry, not completion', () => {
    const { observer, onTitleChange, onAgentBecameIdle } = createObserver()
    observer.processObservedTitles([], 'stale-probe', false)
    vi.advanceTimersByTime(3_200)

    expect(onTitleChange).toHaveBeenCalledWith('Claude Code', 'Claude Code', {
      staleWorkingTitleClear: true
    })
    expect(onAgentBecameIdle).toHaveBeenCalledWith('Claude Code', {
      status: 'idle',
      staleWorkingTitleClear: true
    })
  })

  it('leaves an agent-authored working-to-idle title untagged', () => {
    const { observer, onTitleChange, onAgentBecameIdle } = createObserver()
    observer.processObservedTitles([], 'stale-probe', false)
    observer.processObservedTitles(['Claude Code'], 'none', false)
    vi.advanceTimersByTime(3_200)

    expect(onTitleChange).toHaveBeenCalledTimes(1)
    expect(onTitleChange).toHaveBeenCalledWith('Claude Code', 'Claude Code')
    expect(onAgentBecameIdle).toHaveBeenCalledWith('Claude Code', { status: 'idle' })
  })
})

it('settles named Codex hook frames once while preserving the native title', () => {
  const edges: string[] = []
  const titles: string[] = []
  const output = createPtyOutputProcessor({
    onTitleChange: (label) => titles.push(label),
    onAgentBecameWorking: () => edges.push('working'),
    onAgentBecameIdle: (label, meta) => edges.push(`${meta?.status}: ${label}`),
    onAgentExited: () => edges.push('exited')
  })
  const paint = (label: string, namedCodexStatus?: 'working' | 'idle') =>
    output.processData(
      `\x1b]0;${label}\x07`,
      {},
      undefined,
      namedCodexStatus ? { namedCodexStatus } : undefined
    )
  try {
    paint('⠙ Cedar | mailbox')
    paint('Cedar | mailbox')
    output.flushPendingSideEffects()
    expect(edges).toEqual(['working'])

    output.processData('\x1b]0;Cedar |', {})
    paint('Cedar | mailbox', 'idle')
    output.processData(' mailbox\x07', {})
    paint('Cedar | mailbox', 'idle')
    paint('Cedar | mailbox', 'working')
    paint('Cedar | mailbox', 'working')
    paint('Cedar | mailbox', 'idle')
    output.flushPendingSideEffects()
    expect(edges).toEqual(['working', 'idle: Cedar | mailbox', 'working', 'idle: Cedar | mailbox'])
    expect(titles.slice(2)).toEqual(Array<string>(6).fill('Cedar | mailbox'))
  } finally {
    output.disposePendingSideEffectGauge()
  }
})
