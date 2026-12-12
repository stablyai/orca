import { describe, expect, it } from 'vitest'
import { createAgentSurfaceRecorder } from './agent-surface-memory'

function deferred(): { promise: Promise<boolean>; resolve: (value: boolean) => void } {
  let resolve!: (value: boolean) => void
  const promise = new Promise<boolean>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('createAgentSurfaceRecorder', () => {
  it('keeps the latest accepted launch when an earlier one settles later', async () => {
    const stored = new Map<string, string>()
    const record = createAgentSurfaceRecorder((key, surface) => stored.set(key, surface))

    const slowChat = deferred()
    const chat = record('host-a/claude', 'chat', slowChat.promise)
    record('host-a/claude', 'terminal', true)
    slowChat.resolve(true)
    await chat
    expect(stored.get('host-a/claude')).toBe('terminal')

    const slowChatAgain = deferred()
    const chatAgain = record('host-a/claude', 'chat', slowChatAgain.promise)
    record('host-a/claude', 'terminal', false)
    slowChatAgain.resolve(true)
    await chatAgain
    expect(stored.get('host-a/claude')).toBe('chat')
  })
})
