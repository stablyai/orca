import { expect, it, vi } from 'vitest'
import { Session } from './session'
import { writeNumberedSessionInput } from './session-input-path'
import { createRecordingMockSubprocess } from '../providers/testing/daemon-pty-adapter-harness.test-fixture'

it('never repeats a key or writes a suffix across a gap when two connections overlap', () => {
  const subprocess = createRecordingMockSubprocess()
  const create = (incarnationId?: string) =>
    new Session({
      incarnationId,
      sessionId: 'pane',
      subprocess,
      cols: 80,
      rows: 24,
      shellReadySupported: false
    })
  const session = create()
  const old: number[] = []
  const next: (number | string)[] = []
  const shell = session.incarnationId
  const frame = { stream: 'owner', shell, resumed: true }
  const resend = (seq: number, data: string, target = shell) =>
    writeNumberedSessionInput(session, data, { ...frame, seq, shell: target }, (ack) =>
      next.push(ack.reason ?? ack.applied)
    )
  try {
    writeNumberedSessionInput(session, 'a', { ...frame, seq: 1 }, (ack) => old.push(ack.applied))
    resend(1, 'a')
    resend(3, '\r')
    resend(2, 'b', 'other')
    resend(4, '\r')
    resend(2, 'b')
    writeNumberedSessionInput(session, 'b', { ...frame, seq: 2 }, (ack) => old.push(ack.applied))
    expect(subprocess.writes.join('')).toBe('ab')
    expect(old).toEqual([1, 2])
    expect(next).toEqual([1, 'gap', 'other-shell', 'gap', 2])
    vi.useFakeTimers()
    const start = (stream: string, resumed = false) =>
      writeNumberedSessionInput(session, 'x', { shell, stream, seq: 1, resumed }, (ack) =>
        next.push(ack.reason ?? ack.applied)
      )
    for (let i = 0; i < 63; i++) {
      start(String(i))
    }
    expect(start('new')).toBe(false)
    vi.advanceTimersByTime(300_000)
    resend(2, 'b')
    expect.soft(start('new')).toBe(true)
    start('0', true)
    expect(next.at(-1)).toBe('unknown')
    expect.soft(start('0')).toBe(true)
    expect(start('owner')).toBe(false)

    const adopted = create(shell)
    try {
      writeNumberedSessionInput(adopted, '\r', { ...frame, seq: 1 }, (ack) =>
        next.push(ack.reason ?? ack.applied)
      )
      expect(next.at(-1)).toBe('unknown')
      expect(subprocess.writes.at(-1)).toBe('x')
    } finally {
      adopted.dispose()
    }
  } finally {
    vi.useRealTimers()
    session.dispose()
  }
})
