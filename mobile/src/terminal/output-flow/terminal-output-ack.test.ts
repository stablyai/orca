import { describe, expect, it, vi } from 'vitest'
import type { TerminalWebViewCommand } from '../webview/terminal-webview-messages'
import { createTerminalDocumentWrites } from './terminal-output-ack'
import {
  TERMINAL_WRITE_ACK_HOLD_MAX_MS,
  TERMINAL_WRITE_FLUSH_WINDOW_MS
} from './terminal-write-coalescer'

describe('createTerminalDocumentWrites backpressure invariants', () => {
  it('coalesces burst writes while an acked batch is in flight and preserves flushNow ordering', () => {
    vi.useFakeTimers()
    try {
      const posted: TerminalWebViewCommand[] = []
      const settled: string[] = []
      const writes = createTerminalDocumentWrites((cmd) => posted.push(cmd), { coalesce: true })

      writes.parseAck.writeWithParseAck('chunk-1|', () => settled.push('1'))
      expect(posted).toEqual([{ type: 'write', data: 'chunk-1|', ackId: 1 }])

      vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS * 2)
      writes.parseAck.writeWithParseAck('chunk-2|', () => settled.push('2'))
      writes.parseAck.writeWithParseAck('chunk-3|', () => settled.push('3'))
      vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS * 2)
      expect(posted).toHaveLength(1)

      writes.ackParsed(1)
      expect(settled).toEqual(['1'])
      expect(posted).toEqual([
        { type: 'write', data: 'chunk-1|', ackId: 1 },
        { type: 'write', data: 'chunk-2|chunk-3|', ackId: 2 }
      ])

      // Explicit flushNow (before resize/reflow) bypasses in-flight hold to keep command order intact.
      writes.parseAck.writeWithParseAck('chunk-4|', () => settled.push('4'))
      writes.flushNow()
      expect(posted).toEqual([
        { type: 'write', data: 'chunk-1|', ackId: 1 },
        { type: 'write', data: 'chunk-2|chunk-3|', ackId: 2 },
        { type: 'write', data: 'chunk-4|', ackId: 3 }
      ])

      writes.ackParsed(2)
      writes.ackParsed(3)
      expect(settled).toEqual(['1', '2', '3', '4'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('expires stuck acks after the hold watchdog so future writes are never permanently degraded', () => {
    vi.useFakeTimers()
    try {
      const posted: TerminalWebViewCommand[] = []
      const settled: string[] = []
      const writes = createTerminalDocumentWrites((cmd) => posted.push(cmd), { coalesce: true })

      // Ack 1 is lost and never returns.
      writes.parseAck.writeWithParseAck('lost|', () => settled.push('lost'))
      writes.parseAck.writeWithParseAck('held|', () => settled.push('held'))
      expect(posted).toHaveLength(1)

      vi.advanceTimersByTime(TERMINAL_WRITE_ACK_HOLD_MAX_MS)
      expect(posted).toEqual([
        { type: 'write', data: 'lost|', ackId: 1 },
        { type: 'write', data: 'held|', ackId: 2 }
      ])

      // Once ack 2 completes, the lost ack 1 must no longer block subsequent immediate writes.
      writes.ackParsed(2)
      vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS)
      writes.parseAck.writeWithParseAck('echo', () => settled.push('echo'))
      expect(posted).toEqual([
        { type: 'write', data: 'lost|', ackId: 1 },
        { type: 'write', data: 'held|', ackId: 2 },
        { type: 'write', data: 'echo', ackId: 3 }
      ])

      // A very late ack 1 still settles its original host credit without losing accounting.
      writes.ackParsed(1)
      writes.ackParsed(3)
      expect(settled).toEqual(['held', 'lost', 'echo'])

      // A lost ack while idle expires by timestamp so the next keystroke delivers immediately without a 500ms stall.
      vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS)
      writes.parseAck.writeWithParseAck('idle-lost|', () => settled.push('idle-lost'))
      expect(posted).toHaveLength(4)
      vi.advanceTimersByTime(TERMINAL_WRITE_ACK_HOLD_MAX_MS)
      writes.parseAck.writeWithParseAck('k', () => settled.push('k'))
      expect(posted).toHaveLength(5)
      expect(posted[4]).toEqual({ type: 'write', data: 'k', ackId: 5 })
    } finally {
      vi.useRealTimers()
    }
  })
})
