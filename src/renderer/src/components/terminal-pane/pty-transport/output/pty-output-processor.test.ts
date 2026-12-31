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

  it('does not join output behind a gap to what came in place of older output', () => {
    const { processor } = createWorkingProcessor()
    const onData = vi.fn()
    processor.processData('\x1b]52;c;aGk=', { onData }, {}, {})
    processor.noteSkippedOutput()
    processor.processData('aGk=\x07', { onData }, {}, { seq: 20 })

    expect(onData.mock.lastCall?.[1]).not.toHaveProperty('escapeBefore')
  })

  it.each([
    ['cuts a folder', 'text\x1b]', '7;file://h/new\x07', ['text', '7;file://h/new\x07']],
    [
      'joins two status reports',
      'text\x1b]9999;{"state":"working","prompt":"',
      'other","agentType":"claude"}\x07end',
      ['text', 'end']
    ]
  ])('never %s with what it held back before a gap', (_what, before, behind, drawn) => {
    const onAgentStatus = vi.fn()
    const onData = vi.fn()
    const processor = createPtyOutputProcessor({ onAgentStatus })
    processor.processData(before, { onData }, {}, { seq: 100, rawLength: before.length })
    processor.processData(behind, { onData }, {}, { seq: 200, rawLength: behind.length })
    processor.flushPendingSideEffects()

    expect(onData.mock.calls.map(([data]) => data)).toEqual(drawn)
    expect(onAgentStatus).not.toHaveBeenCalled()
  })

  it('puts no held back ESC into the clipboard text behind output that the host dropped', () => {
    const onData = vi.fn()
    const processor = createPtyOutputProcessor({})
    processor.processData('text\x1b', { onData }, {}, { seq: 5, rawLength: 5 })
    processor.processData('', { onData }, {}, { droppedOutput: true, rawLength: 0 })
    processor.processData('aGVsbG8=\x07', { onData }, {}, { seq: 100, rawLength: 9 })

    expect(onData.mock.calls.map(([data]) => data)).toEqual(['text', '', 'aGVsbG8=\x07'])
  })

  it('keeps the start of an image that replaces output cut inside a status record', () => {
    const { processor, feed } = createWorkingProcessor()
    const image = '\x1b[2J\x1b[3J\x1b[H\x1b]8;;\x1b\\screen'
    const onReplayData = vi.fn()
    feed('\x1b]9999;{"state":"wor')
    processor.processData(
      image,
      { onReplayData },
      { replayingBufferedData: true, suppressAttentionEvents: true, snapshotSeq: 9 }
    )

    expect(onReplayData).toHaveBeenCalledWith(image, { snapshotSeq: 9 })
  })

  it('completes a status report across an image without content', () => {
    const onAgentStatus = vi.fn()
    const processor = createPtyOutputProcessor({ onAgentStatus })
    processor.processData('\x1b]9999;{"state":"do', {})
    processor.processData(
      '',
      {},
      { replayingBufferedData: true, suppressAttentionEvents: true, snapshotSeq: 20 }
    )
    processor.processData('ne","prompt":"p","agentType":"claude"}\x07', {})
    processor.flushPendingSideEffects()

    expect(onAgentStatus).toHaveBeenCalledWith(expect.objectContaining({ state: 'done' }))
  })

  it.each([
    ['screen', '\x1b]9999;{"state":"do', '', 'ne","prompt":"p","agentType":"claude"}\x07'],
    ['', '\x1b]99', '', '99;{"state":"done","prompt":"p","agentType":"claude"}\x07'],
    ['', '\x1b]99', '\x07\x1b]99', '99;{"state":"done","prompt":"p","agentType":"claude"}\x07']
  ])(
    'reads a status report once that begins in an image (%j, %j, then %j)',
    (image, pendingEscapeTailAnsi, standIn, rest) => {
      const onAgentStatus = vi.fn()
      const processor = createPtyOutputProcessor({ onAgentStatus })
      processor.processData(
        image,
        {},
        {
          replayingBufferedData: true,
          suppressAttentionEvents: true,
          snapshotSeq: 20,
          pendingEscapeTailAnsi
        }
      )
      if (standIn) {
        processor.processData(standIn, {}, {}, {})
      }
      for (const [at, block] of [rest.slice(0, 5), rest.slice(5)].entries()) {
        processor.processData(block, {}, {}, { seq: at ? 20 + rest.length : 25 })
      }
      processor.flushPendingSideEffects()

      expect(onAgentStatus).toHaveBeenCalledTimes(1)
      expect(onAgentStatus).toHaveBeenCalledWith(expect.objectContaining({ state: 'done' }))
    }
  )

  it.each([['\x1b]9999;{"state":"do'], [undefined]])(
    'does not ring for the end of a status report that an image ends in (%j)',
    (pendingEscapeTailAnsi) => {
      const onBell = vi.fn()
      const processor = createPtyOutputProcessor({ onBell })
      processor.processData('\x1b]9999;{"state":"do', {})
      processor.processData(
        'screen',
        {},
        {
          replayingBufferedData: true,
          suppressAttentionEvents: true,
          snapshotSeq: 20,
          pendingEscapeTailAnsi
        }
      )
      processor.processData('ne"}\x07', {})
      processor.flushPendingSideEffects()
      expect(onBell).not.toHaveBeenCalled()
      processor.processData('\x07', {})
      processor.flushPendingSideEffects()
      expect(onBell).toHaveBeenCalledTimes(1)
    }
  )

  it('reads a title split before an image that an older host pushed ahead of the rest', () => {
    const { processor, onTitleChange } = createWorkingProcessor()
    processor.processData('\x1b]0;✳ Cla', {}, {}, { seq: 9 })
    processor.processData('screen', {}, { replayingBufferedData: true, snapshotSeq: 12 })
    processor.processData('ude Code\x07', {}, {}, { seq: 18 })
    processor.flushPendingSideEffects()

    expect(onTitleChange).toHaveBeenCalledWith('✳ Claude Code', expect.anything())
  })

  it('drops the carried title prefix across an output gap', () => {
    const { processor, feed, onTitleChange } = createWorkingProcessor()
    feed('\x1b]0;✳ Claude')
    processor.resetAgentStatusCarry()
    feed(' Code\x07')

    expect(onTitleChange).not.toHaveBeenCalled()
  })
})
