import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import {
  EmptyResultSchema,
  LATEST_PROTOCOL_VERSION,
  type InitializeResult,
  type LoggingLevel
} from '@modelcontextprotocol/sdk/types.js'
import { describe, expect, it } from 'vitest'
import { agentSessionPeer } from './shared-mcp-peer'

const CHILD_WITH_LOGGING: InitializeResult = {
  protocolVersion: LATEST_PROTOCOL_VERSION,
  capabilities: { logging: {} },
  serverInfo: { name: 'child', version: '1' }
}

async function connectPeer(onSetLevel?: (level: LoggingLevel) => Promise<void> | void) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const session = agentSessionPeer(CHILD_WITH_LOGGING, onSetLevel)
  await session.peer.connect(serverSide)
  const client = new Client({ name: 'agent', version: '1' })
  await client.connect(clientSide)
  const setLevel = (level: LoggingLevel) =>
    client.request({ method: 'logging/setLevel', params: { level } }, EmptyResultSchema)
  return { client, session, setLevel }
}

describe('agentSessionPeer', () => {
  it('rolls back the session log level when onSetLevel fails', async () => {
    let fail = false
    const { client, session, setLevel } = await connectPeer(async () => {
      if (fail) {
        throw new Error('child rejected level')
      }
    })
    try {
      await setLevel('error')
      expect(session.level()).toBe('error')
      expect(session.wants('info')).toBe(false)
      expect(session.wants('error')).toBe(true)

      fail = true
      await expect(setLevel('debug')).rejects.toThrow()
      expect(session.level()).toBe('error')
      expect(session.wants('info')).toBe(false)
    } finally {
      await client.close()
      await session.peer.close()
    }
  })

  it('does not overwrite a newer log level when an earlier onSetLevel rejects', async () => {
    let rejectFirst!: (error: Error) => void
    let calls = 0
    const { client, session, setLevel } = await connectPeer(async () => {
      calls += 1
      if (calls === 1) {
        await new Promise<void>((_resolve, reject) => {
          rejectFirst = reject
        })
      }
    })
    try {
      const first = setLevel('debug')
      const second = setLevel('warning')
      await second
      expect(session.level()).toBe('warning')

      rejectFirst(new Error('stale failure'))
      await expect(first).rejects.toThrow()
      expect(session.level()).toBe('warning')
      expect(session.wants('info')).toBe(false)
      expect(session.wants('warning')).toBe(true)
    } finally {
      await client.close()
      await session.peer.close()
    }
  })
})
