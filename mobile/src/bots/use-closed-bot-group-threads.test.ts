import { describe, expect, it } from 'vitest'
import {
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

  it('reads legacy flat arrays into local scope and recovers from corrupt JSON', () => {
    expect(parseClosedBotGroupThreads('["t-1", "", 42, "t-2", "t-1"]')).toEqual({
      local: ['t-1', 't-2']
    })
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
})
