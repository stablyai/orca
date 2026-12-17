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

  it('reads a split permission title as permission, not a stale idle', () => {
    const { feed, onAgentBecameIdle } = createWorkingProcessor()
    feed('\x1b]0;Claude Code - action req', 'uired\x07')
    vi.advanceTimersByTime(3_200)

    expect(onAgentBecameIdle).toHaveBeenCalledTimes(1)
    expect(onAgentBecameIdle).toHaveBeenCalledWith('Claude Code - action required', {
      status: 'permission'
    })
  })

  it('orders program activity after a title completed from a carried prefix', () => {
    const { feed, onAgentBecameIdle } = createWorkingProcessor()
    // A long carried prefix would place the activity before the title if its end kept the carried offset.
    feed(`\x1b]0;✳ ${'x'.repeat(200)}`, ' Claude Code\x07\x1b]7501;state=working:app=claude\x07')

    expect(onAgentBecameIdle).toHaveBeenCalledWith(`✳ ${'x'.repeat(200)} Claude Code`, {
      status: 'idle'
    })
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

  it('drops the carried title prefix when a replay clears the terminal', () => {
    const { processor, feed, onTitleChange } = createWorkingProcessor()
    feed('\x1b]0;✳ Claude')
    processor.processData('snapshot', {}, { replayingBufferedData: true })
    feed(' Code\x07')

    expect(onTitleChange).not.toHaveBeenCalled()
  })

  it('drops the carried title prefix when accumulated state is cleared', () => {
    const { processor, feed, onTitleChange } = createWorkingProcessor()
    feed('\x1b]0;✳ Claude')
    processor.clearAccumulatedState()
    feed(' Code\x07')

    expect(onTitleChange).not.toHaveBeenCalled()
  })

  it('drops the carried title prefix across an output gap', () => {
    const { processor, feed, onTitleChange } = createWorkingProcessor()
    feed('\x1b]0;✳ Claude')
    processor.resetAgentStatusCarry()
    feed(' Code\x07')

    expect(onTitleChange).not.toHaveBeenCalled()
  })
})
