import { describe, expect, it } from 'vitest'
import { RendererHumanInputSequence } from './renderer-human-input-sequence'
import { createPtyInputWriteQueue } from '../pty-transport/input/pty-input-write-queue'
import { createPtyPreconnectInputBuffer } from '../pty-transport/input/pty-preconnect-input-buffer'

describe('renderer human input sequence', () => {
  it('numbers key and IME captures before forwarding and does not reuse an unpaired IME number', () => {
    const sequence = new RendererHumanInputSequence()
    expect(sequence.captureOnData('a', true)).toEqual({
      sequence: 1,
      source: 'xterm-data',
      data: 'a'
    })
    const ime = sequence.beginImeCommit('漢')
    expect(ime.sequence).toBe(2)
    expect(sequence.captureOnData('漢', true)).toBe(ime)
    sequence.endImeCommit()
    expect(sequence.captureOnData('\x1b[6n', false)).toBeNull()
    expect(sequence.captureOnData('b', true)?.sequence).toBe(3)

    expect(sequence.beginImeCommit('c').sequence).toBe(4)
    expect(sequence.captureOnData('d', true)?.sequence).toBe(5)
    expect(sequence.captureOnData('c', true)).toEqual({
      sequence: 6,
      source: 'xterm-data',
      data: 'c'
    })

    expect(sequence.beginImeCommit('e').sequence).toBe(7)
    sequence.endImeCommit()
    expect(sequence.captureOnData('e', true)).toEqual({
      sequence: 8,
      source: 'xterm-data',
      data: 'e'
    })
  })

  it('matches a synchronous IME onData even when the physical input signal does not classify it', () => {
    const sequence = new RendererHumanInputSequence()
    const ime = sequence.beginImeCommit('字')
    expect(sequence.captureOnData('字', false)).toBe(ime)
    sequence.endImeCommit()
  })

  it('keeps distinct capture numbers on queued writes instead of coalescing across them', async () => {
    const writes: { data: string; captureSequence: number | undefined }[] = []
    const queue = createPtyInputWriteQueue({
      isWritable: () => true,
      write: (_id, data, _kind, captureSequence) => {
        writes.push({ data, captureSequence })
      }
    })
    expect(queue.enqueue('pty', 'a', 'driving', 1)).toBe(true)
    expect(queue.enqueue('pty', '漢', 'driving', 2)).toBe(true)
    await queue.waitForDrain()
    expect(writes).toEqual([
      { data: 'a', captureSequence: 1 },
      { data: '漢', captureSequence: 2 }
    ])
  })

  it('preserves capture numbers through a buffered local connection and keeps recovery entries separate', async () => {
    const buffer = createPtyPreconnectInputBuffer([], { recoveryHold: true })
    const forwarded: { data: string; captureSequence: number | undefined }[] = []
    expect(buffer.enqueue('a', 'ordinary', 'driving', undefined, 1)).toBe(true)
    expect(buffer.enqueue('b', 'ordinary', 'driving', undefined, 2)).toBe(true)
    await buffer.flush({
      isCurrent: () => true,
      sendInput: (data, _kind, captureSequence) => {
        forwarded.push({ data, captureSequence })
        return true
      },
      sendInputImmediate: () => true
    })
    expect(forwarded).toEqual([
      { data: 'a', captureSequence: 1 },
      { data: 'b', captureSequence: 2 }
    ])
  })
})
