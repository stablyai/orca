import { describe, expect, it } from 'vitest'
import {
  applyPendingClosedThreadChanges,
  closedBotGroupThreadsScope,
  parseClosedBotGroupThreads,
  serializeClosedBotGroupThreads
} from './use-closed-bot-group-threads'

describe('closed bot group threads codec', () => {
  it('round-trips local and relayed execution-host scopes without colliding', () => {
    const local = closedBotGroupThreadsScope(undefined)
    const remote = closedBotGroupThreadsScope('runtime:studio-mac')
    const encoded = serializeClosedBotGroupThreads(
      { [local]: ['t-1', 't-1', 't-2'], [remote]: ['t-9'] },
      local
    )
    expect(encoded).not.toBeNull()
    expect(parseClosedBotGroupThreads(encoded)).toEqual({
      local: ['t-1', 't-2'],
      'runtime:studio-mac': ['t-9']
    })
  })

  it('recovers from non-object, corrupt, and missing storage payloads', () => {
    expect(parseClosedBotGroupThreads('["t-1", "t-2"]')).toEqual({})
    expect(parseClosedBotGroupThreads('{not-json')).toEqual({})
    expect(parseClosedBotGroupThreads(null)).toEqual({})
  })

  it('trims oldest IDs to stay within the storage cap and removes empty records', () => {
    const encoded = serializeClosedBotGroupThreads(
      { local: ['thread-1', 'thread-2', 'thread-3', 'thread-4'] },
      'local',
      38
    )
    expect(encoded).not.toBeNull()
    expect(encoded!.length).toBeLessThanOrEqual(38)
    expect(parseClosedBotGroupThreads(encoded)).toEqual({ local: ['thread-3', 'thread-4'] })
    expect(serializeClosedBotGroupThreads({ local: [] }, 'local')).toBeNull()
  })

  it('reconciles pre-load opens and closes onto the persisted record without clobbering', () => {
    const loaded = { local: ['t-1', 't-2'], 'runtime:studio-mac': ['t-9'] }
    expect(
      applyPendingClosedThreadChanges(loaded, [
        { scope: 'local', id: 't-1', closed: false },
        { scope: 'local', id: 't-3', closed: true }
      ])
    ).toEqual({
      local: ['t-2', 't-3'],
      'runtime:studio-mac': ['t-9']
    })
    expect(
      applyPendingClosedThreadChanges(loaded, [
        { scope: 'local', id: 't-2', closed: true },
        { scope: 'local', id: 't-99', closed: false }
      ])
    ).toBe(loaded)
  })
})
