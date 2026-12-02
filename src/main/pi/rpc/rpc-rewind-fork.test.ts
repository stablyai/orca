import { describe, expect, it, vi } from 'vitest'
import { forkPiRpcSessionForRewind } from './rpc-rewind-fork'

const SOURCE = '/host/account/sessions/source.jsonl'
const FORK = '/host/account/sessions/fork.jsonl'

const user = (id: string, parentId: string, content: unknown) => ({
  type: 'message',
  id,
  parentId,
  timestamp: '2026-10-27T10:00:00.000Z',
  message: { role: 'user', content }
})
const answer = (id: string, parentId: string) => ({
  type: 'message',
  id,
  parentId,
  timestamp: '2026-10-27T10:00:01.000Z',
  message: { role: 'assistant', content: [{ type: 'text', text: `answer ${id}` }] }
})
// The abandoned prompt sits on another branch, so it must not count as one the chat removes.
const ENTRIES = [
  { type: 'model_change', id: 'm0', parentId: null, timestamp: '2026-10-27T09:59:59.000Z' },
  user('u1', 'm0', [{ type: 'text', text: 'first' }]),
  answer('a1', 'u1'),
  user('abandoned', 'a1', 'tried in the terminal'),
  user('u2', 'a1', 'second'),
  answer('a2', 'u2'),
  user('u3', 'a2', [
    { type: 'text', text: 'third' },
    { type: 'image', data: 'AAAA', mimeType: 'image/png' }
  ]),
  answer('a3', 'u3')
]

function piChild(
  options: { forks?: boolean; forkReply?: unknown; entries?: readonly object[] } = {}
) {
  let sessionFile = SOURCE
  const request = vi.fn(async (command: string, _params?: Record<string, unknown>) => {
    if (command === 'get_state') {
      return { sessionFile, isStreaming: false, isCompacting: false }
    }
    if (command === 'get_entries') {
      const entries = options.entries ?? ENTRIES
      return { entries, leafId: (entries.at(-1) as { id: string }).id }
    }
    if (command === 'fork') {
      sessionFile = options.forks === false ? SOURCE : FORK
      return 'forkReply' in options ? options.forkReply : { text: 'second', cancelled: false }
    }
    throw new Error(`unexpected ${command}`)
  })
  return { connection: { request }, close: vi.fn(async () => undefined) }
}

describe('Pi rewind fork', () => {
  it("forks with Pi's own fork at the first removed prompt of the active branch", async () => {
    const child = piChild()
    await expect(
      forkPiRpcSessionForRewind(child, {
        sessionId: SOURCE,
        prompts: ['second', 'third'],
        keptPrompts: []
      })
    ).resolves.toEqual({
      ok: true,
      fork: {
        sessionId: FORK,
        sourceSessionId: SOURCE,
        throughEntryId: 'a1',
        materialized: true,
        replacesSessionId: SOURCE
      }
    })
    expect(child.connection.request.mock.calls.map(([command]) => command)).toEqual([
      'get_state',
      'get_entries',
      'fork',
      'get_state'
    ])
    expect(child.connection.request).toHaveBeenCalledWith('fork', { entryId: 'u2' })
  })

  it('marks no kept history when the fork keeps no answer, since Pi saves that fork only later', async () => {
    const child = piChild()
    const forked = await forkPiRpcSessionForRewind(child, {
      sessionId: SOURCE,
      prompts: ['first', 'second', 'third'],
      keptPrompts: []
    })
    expect(forked).toEqual({
      ok: true,
      fork: {
        sessionId: FORK,
        sourceSessionId: SOURCE,
        materialized: true,
        replacesSessionId: SOURCE
      }
    })
    expect(child.connection.request).toHaveBeenCalledWith('fork', { entryId: 'u1' })
  })

  it("refuses without forking when Pi's branch does not end with the chat's prompts", async () => {
    for (const prompts of [['first', 'third'], ['zero', 'first', 'second', 'third'], []]) {
      const child = piChild()
      await expect(
        forkPiRpcSessionForRewind(child, { sessionId: SOURCE, prompts, keptPrompts: [] })
      ).resolves.toEqual({ ok: false, reason: 'proof-mismatch' })
      expect(child.connection.request).not.toHaveBeenCalledWith('fork', expect.anything())
    }
  })

  it('refuses when a prompt Pi would drop could be a late prompt the chat keeps', async () => {
    // The chat keeps the second 'repeat' with the first turn and removes the earlier one, so a
    // fork found by text alone would land on the kept prompt.
    const entries = [
      ...ENTRIES.slice(0, 3),
      user('u2', 'a1', 'repeat'),
      answer('a2', 'u2'),
      user('late', 'a2', 'repeat'),
      answer('a3', 'late')
    ]
    const child = piChild({ entries })
    await expect(
      forkPiRpcSessionForRewind(child, {
        sessionId: SOURCE,
        prompts: ['repeat'],
        keptPrompts: ['repeat']
      })
    ).resolves.toEqual({ ok: false, reason: 'proof-mismatch' })
    expect(child.connection.request).not.toHaveBeenCalledWith('fork', expect.anything())

    // A kept prompt Pi holds before the fork point is not dropped, so the fork goes ahead.
    const kept = piChild()
    await expect(
      forkPiRpcSessionForRewind(kept, {
        sessionId: SOURCE,
        prompts: ['second', 'third'],
        keptPrompts: ['first']
      })
    ).resolves.toMatchObject({ ok: true })
    expect(kept.connection.request).toHaveBeenCalledWith('fork', { entryId: 'u2' })
  })

  it('stops a Pi that did not report its fork, so the next start resumes the recorded chat', async () => {
    const child = piChild({ forks: false })
    await expect(
      forkPiRpcSessionForRewind(child, { sessionId: SOURCE, prompts: ['third'], keptPrompts: [] })
    ).rejects.toThrow('did not report its rewind fork')
    expect(child.close).toHaveBeenCalledOnce()
  })

  it('stops a Pi whose fork reply is unreadable, since Pi may have forked anyway', async () => {
    const child = piChild({ forkReply: { text: 'second' } })
    child.close.mockRejectedValueOnce(new Error('Pi writer killed'))
    await expect(
      forkPiRpcSessionForRewind(child, { sessionId: SOURCE, prompts: ['third'], keptPrompts: [] })
    ).rejects.toThrow('cancelled')
    expect(child.close).toHaveBeenCalledOnce()
  })
})
