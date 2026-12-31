import { expect, it } from 'vitest'
import { Session } from './session'
import { writeNumberedSessionInput } from './session-input-path'
import { createRecordingMockSubprocess } from '../providers/testing/daemon-pty-adapter-harness.test-fixture'

it('never repeats a key or writes a suffix across a gap when two connections overlap', () => {
  const subprocess = createRecordingMockSubprocess()
  const session = new Session({
    sessionId: 'pane',
    subprocess,
    cols: 80,
    rows: 24,
    shellReadySupported: false
  })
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
  } finally {
    session.dispose()
  }
})
