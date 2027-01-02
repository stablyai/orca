import { expect, it } from 'vitest'
import { RuntimeTerminalWriter } from './runtime-terminal-writer'

// A send whose text went out is never a refusal: a caller that resends would type it twice.
it('reports a partial write, not a refusal, when the Enter is refused after the text went out', async () => {
  const writer = new RuntimeTerminalWriter(
    () => true,
    () => 'linux',
    () => null,
    undefined,
    async () => true
  )
  const refusing = (refuse: (data?: string) => boolean) => ({
    inputKind: 'driving' as const,
    beforeWrite: (_ptyId: string, data?: string) => {
      if (refuse(data)) {
        throw new Error('terminal_guard_not_writable')
      }
    }
  })
  const action = { text: 'y', enter: true }
  await expect(
    writer.writeAction(
      'pty',
      action,
      'y\r',
      refusing((data) => data === '\r')
    )
  ).resolves.toEqual({
    outcome: 'unverifiable',
    reason: 'partial_write',
    bytesHandedToTransport: true
  })
  await expect(
    writer.writeAction(
      'pty',
      action,
      'y\r',
      refusing(() => true)
    )
  ).rejects.toThrow('terminal_guard_not_writable')
})

// Without settlement a caller only sees a throw; a quiet partial_write reads as a delivered send.
it('throws when a later chunk fails without write settlement', async () => {
  let writes = 0
  const writer = new RuntimeTerminalWriter(() => ++writes === 1)
  await expect(
    writer.writeAction('pty', { text: 'x'.repeat(20 * 1024) }, '', { inputKind: 'orchestration' })
  ).rejects.toThrow('terminal_not_writable')
})
