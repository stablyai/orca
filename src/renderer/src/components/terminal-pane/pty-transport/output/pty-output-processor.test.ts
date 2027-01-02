import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPtyOutputProcessor } from './pty-output-processor'

const WORKING_TITLE = '\x1b]0;⠂ Claude Code\x07'

describe('createPtyOutputProcessor split OSC titles', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function createWorkingProcessor() {
    const onTitleChange = vi.fn()
    const onAgentBecameIdle = vi.fn()
    const processor = createPtyOutputProcessor({ onTitleChange, onAgentBecameIdle })
    const feed = (...chunks: string[]): void => {
      for (const chunk of chunks) {
        processor.processData(chunk, {})
      }
      processor.flushPendingSideEffects()
    }
    feed(WORKING_TITLE)
    onTitleChange.mockClear()
    return { processor, feed, onTitleChange, onAgentBecameIdle }
  }

  it.each([
    ['inside the text', ['\x1b]0;✳ Claude', ' Code\x07']],
    ['before the ST backslash', ['\x1b]0;✳ Claude Code\x1b', '\\']],
    ['across three chunks', ['\x1b]0', ';✳ Claude', ' Code\x07']]
  ])('reads an idle title split %s once it completes', (_label, chunks) => {
    const { feed, onTitleChange, onAgentBecameIdle } = createWorkingProcessor()
    feed(...chunks)

    expect(onTitleChange).toHaveBeenCalledTimes(1)
    expect(onTitleChange).toHaveBeenCalledWith('✳ Claude Code', '✳ Claude Code')
    expect(onAgentBecameIdle).toHaveBeenCalledWith('✳ Claude Code', { status: 'idle' })
    vi.advanceTimersByTime(3_200)
    expect(onTitleChange).toHaveBeenCalledTimes(1)
  })

  it('reads a title completed after a snapshot whose pending escape opened it', () => {
    const { processor, feed, onTitleChange } = createWorkingProcessor()
    processor.processData(
      'snapshot',
      {},
      {
        replayingBufferedData: true,
        suppressAttentionEvents: true,
        pendingEscapeTailAnsi: '\x1b]0;✳ Claude'
      }
    )
    feed(' Code\x07')

    expect(onTitleChange).toHaveBeenCalledWith('✳ Claude Code', '✳ Claude Code')
  })

  it('hands text detectors an escape once that was split where an image took over', () => {
    const { processor } = createWorkingProcessor()
    const drawn: string[] = []
    const read: string[] = []
    const onData = (data: string, meta?: { coveredOutput?: string }): void => {
      drawn.push(data)
      read.push(meta?.coveredOutput ?? data)
    }
    processor.processData('\x07', { onData }, {}, { coveredOutput: 'Do you \x1b' })
    processor.processData('[1mtrust', { onData }, {}, { seq: 20, rawLength: 8 })
    processor.processData(' this?', { onData }, {}, { seq: 26, rawLength: 6 })

    expect(drawn.join('')).toBe('\x07[1mtrust this?')
    expect(read.join('')).toBe('Do you \x1b[1mtrust this?')
  })

  it('drops the carried title prefix across an output gap', () => {
    const { processor, feed, onTitleChange } = createWorkingProcessor()
    feed('\x1b]0;✳ Claude')
    processor.resetAgentStatusCarry()
    feed(' Code\x07')

    expect(onTitleChange).not.toHaveBeenCalled()
  })
})
