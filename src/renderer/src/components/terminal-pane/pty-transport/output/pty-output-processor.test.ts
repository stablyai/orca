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

  it('replays the screen when a disconnect cuts off an OSC 9999 status', () => {
    const processor = createPtyOutputProcessor({})
    const snapshot = '\x1b[0m\x1b[?1049h\x1b[HLive transcript\r\nready> \x1b[2;8H'
    const output: string[] = []
    const collect = (data: string): void => {
      output.push(data)
    }
    const callbacks = { onData: collect, onReplayData: collect }
    processor.processData('before\x1b]9999;{"state":"', callbacks)
    processor.processData(snapshot, callbacks, {
      replayingBufferedData: true,
      suppressAttentionEvents: true
    })
    processor.processData('af\x1b]9999;{"state":"', callbacks)
    processor.processData('done"}\x07ter', callbacks)

    expect(output.join('')).toBe(
      'before\x1b[0m\x1b[?1049h\x1b[HLive transcript\r\nready> \x1b[2;8Hafter'
    )
  })

  it('continues only the status carried by the snapshot without sending it to xterm', () => {
    const statuses: string[] = []
    let bells = 0
    let text = ''
    const processor = createPtyOutputProcessor({
      onAgentStatus: ({ state }) => statuses.push(state),
      onBell: () => {
        bells++
      }
    })
    const prefix = '\x1b]9999;{"state":"'
    processor.processData(prefix, {})
    processor.processData(
      '',
      {
        onReplayData(data, meta) {
          text += data + (meta?.pendingEscapeTailAnsi ?? '')
        }
      },
      { replayingBufferedData: true, suppressAttentionEvents: true, pendingEscapeTailAnsi: prefix }
    )
    processor.processData('done"}\x07ready', {
      onData(data) {
        text += data
      }
    })
    processor.flushPendingSideEffects()

    expect({ text, statuses, bells }).toEqual({ text: 'ready', statuses: ['done'], bells: 0 })
  })

  it.each([
    ['CAN', '\x18'],
    ['SUB', '\x1a']
  ])('shows the prompt immediately when %s cancels a restored OSC 9999 status', (_, cancel) => {
    const statuses: string[] = []
    const processor = createPtyOutputProcessor({
      onAgentStatus: ({ state }) => statuses.push(state)
    })
    let text = ''
    processor.processData(
      'screen\r\n',
      {
        onReplayData(data, meta) {
          text += data + (meta?.pendingEscapeTailAnsi ?? '')
        }
      },
      {
        replayingBufferedData: true,
        suppressAttentionEvents: true,
        pendingEscapeTailAnsi: '\x1b]9999;{"state":"'
      }
    )
    processor.processData(`done"}${cancel}ready> `, {
      onData(data) {
        text += data
      }
    })
    processor.flushPendingSideEffects()

    expect({ text, statuses }).toEqual({ text: 'screen\r\nready> ', statuses: [] })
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

  it('drops the carried title prefix across an output gap', () => {
    const { processor, feed, onTitleChange } = createWorkingProcessor()
    feed('\x1b]0;✳ Claude')
    processor.resetAgentStatusCarry()
    feed(' Code\x07')

    expect(onTitleChange).not.toHaveBeenCalled()
  })
})
