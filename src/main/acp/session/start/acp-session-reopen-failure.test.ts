import { describe, expect, it, vi } from 'vitest'
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpRequestTimeoutError,
  AcpRpcError
} from '../../transport/acp-errors'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type { AcpDialect } from '../../acp-dialects/acp-dialect'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import { AcpKeptSession } from '../../process/acp-kept-session'
import {
  acpListedSessionFolder,
  acpReopenTakeover,
  acpSessionNotRestoredRow,
  acpSessionOtherFolder
} from './acp-session-reopen-failure'

const resume = {
  sessionId: 'session-1',
  key: 'chat-1',
  mayBeUnsaved: () => Promise.resolve(false),
  lossKeys: [{ key: 'chat-1', reason: 'restore-failed' }]
}

const start = { over: false, now: 1_000, warn: vi.fn() }

describe('acpReopenTakeover', () => {
  it('rethrows a provider request timeout instead of replacing the saved conversation', async () => {
    await expect(
      acpReopenTakeover(new AcpRequestTimeoutError('session/open', 60_000), resume, start)
    ).rejects.toThrow('timed out')
  })

  it('rethrows an auth-required error', async () => {
    await expect(
      acpReopenTakeover(new AcpAuthRequiredError('sign in'), resume, start)
    ).rejects.toThrow('sign in')
  })

  it('rethrows an abandoned start', async () => {
    await expect(
      acpReopenTakeover(new AcpRpcError(-32001, 'refused'), resume, { ...start, over: true })
    ).rejects.toThrow('refused')
  })

  it('never retries on an agent-declared temporary answer', async () => {
    const temporary = new AcpAgentError(-32603, 'busy', { errorName: 'ServerUnavailable' })
    await expect(acpReopenTakeover(temporary, resume, start)).rejects.toBeInstanceOf(
      AgentSessionStartFailure
    )
  })

  it('supersedes on a resource-not-found answer for a session that may be unsaved', async () => {
    const unsaved = { ...resume, mayBeUnsaved: () => Promise.resolve(true) }
    const result = await acpReopenTakeover(
      new AcpRpcError(-32002, 'no such session'),
      unsaved,
      start
    )
    expect(result).toEqual({ supersedesKey: 'chat-1' })
  })

  it('replaces on a plain refusal and warns', async () => {
    const warn = vi.fn()
    const result = await acpReopenTakeover(new AcpRpcError(-32001, 'refused'), resume, {
      ...start,
      warn
    })
    expect(result).toEqual({
      replaces: { key: 'chat-1', reason: 'restore-failed', replacedAt: 1_000 }
    })
    expect(warn).toHaveBeenCalledWith({ scope: 'acp-restore-failed', error: expect.anything() })
  })

  it('falls back to warn-and-replace when mayBeUnsaved itself throws', async () => {
    const broken = { ...resume, mayBeUnsaved: () => Promise.reject(new Error('vault read failed')) }
    const warn = vi.fn()
    const result = await acpReopenTakeover(new AcpRpcError(-32002, 'no such session'), broken, {
      ...start,
      warn
    })
    expect(result).toEqual({
      replaces: { key: 'chat-1', reason: 'restore-failed', replacedAt: 1_000 }
    })
    expect(warn).toHaveBeenCalled()
  })
})

const initialized: InitializeResponse = {
  protocolVersion: 1,
  agentCapabilities: { sessionCapabilities: { list: {} } }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpListedSessionFolder only reads whether `kept` is set; a bare prototype instance carries no state the test needs.
const keptSession = (): AcpStructuredConnection['kept'] => Object.create(AcpKeptSession.prototype)

const listedConnection = (pages: { sessionId: string; cwd: string }[][], kept = false) => {
  const calls: (string | undefined)[] = []
  let call = 0
  return {
    kept: kept ? keptSession() : undefined,
    calls,
    listSessions: async (args?: { cursor?: string }) => {
      calls.push(args?.cursor)
      const page = pages[Math.min(call++, pages.length - 1)]
      return {
        sessions: page,
        nextCursor: call < pages.length ? `cursor-${call}` : undefined
      }
    }
  }
}

describe('acpListedSessionFolder', () => {
  it('finds the session across pages, asking with the returned cursor', async () => {
    const connection = listedConnection([
      [{ sessionId: 'other', cwd: '/a' }],
      [{ sessionId: 'session-1', cwd: '/b' }]
    ])
    const folder = await acpListedSessionFolder('session-1', {
      initialized,
      connection,
      assertStarting: () => undefined
    })
    expect(folder).toBe('/b')
    expect(connection.calls).toEqual([undefined, 'cursor-1'])
  })

  it('returns null when no page lists the session', async () => {
    const connection = listedConnection([[{ sessionId: 'other', cwd: '/a' }]])
    await expect(
      acpListedSessionFolder('session-1', {
        initialized,
        connection,
        assertStarting: () => undefined
      })
    ).resolves.toBeNull()
  })

  it('returns null for a kept agent or an agent without list capability', async () => {
    const kept = listedConnection([[{ sessionId: 'session-1', cwd: '/b' }]], true)
    await expect(
      acpListedSessionFolder('session-1', {
        initialized,
        connection: kept,
        assertStarting: () => undefined
      })
    ).resolves.toBeNull()
    const noList = {
      kept: undefined,
      listSessions: async () => {
        throw new Error('must not be called')
      }
    }
    await expect(
      acpListedSessionFolder('session-1', {
        initialized: { protocolVersion: 1, agentCapabilities: {} },
        connection: noList,
        assertStarting: () => undefined
      })
    ).resolves.toBeNull()
  })

  it('asserts the start is still live between pages', async () => {
    const assertStarting = vi.fn(() => {
      throw new Error('start abandoned')
    })
    const connection = listedConnection([
      [{ sessionId: 'other', cwd: '/a' }],
      [{ sessionId: 'session-1', cwd: '/b' }]
    ])
    await expect(
      acpListedSessionFolder('session-1', { initialized, connection, assertStarting })
    ).rejects.toThrow('start abandoned')
  })
})

describe('acpSessionOtherFolder', () => {
  const dialectWith = (gate: boolean): AcpDialect => ({
    sessionInOtherFolder: () => gate
  })

  it('returns the listed folder when the dialect recognizes the refusal', async () => {
    const connection = listedConnection([[{ sessionId: 'session-1', cwd: '/elsewhere' }]])
    await expect(
      acpSessionOtherFolder(new AcpAgentError(-32001, 'refused'), 'session-1', '/here', {
        dialect: dialectWith(true),
        initialized,
        connection,
        assertStarting: () => undefined
      })
    ).resolves.toBe('/elsewhere')
  })

  it('returns null when the dialect does not recognize the refusal or the session lists in cwd', async () => {
    const connection = listedConnection([[{ sessionId: 'session-1', cwd: '/here' }]])
    await expect(
      acpSessionOtherFolder(new AcpAgentError(-32001, 'refused'), 'session-1', '/here', {
        dialect: dialectWith(true),
        initialized,
        connection,
        assertStarting: () => undefined
      })
    ).resolves.toBeNull()
    await expect(
      acpSessionOtherFolder(new AcpAgentError(-32001, 'refused'), 'session-1', '/here', {
        dialect: dialectWith(false),
        initialized,
        connection,
        assertStarting: () => undefined
      })
    ).resolves.toBeNull()
  })

  it('returns null for a non-agent error', async () => {
    await expect(
      acpSessionOtherFolder(new Error('nope'), 'session-1', '/here', {
        dialect: dialectWith(true),
        initialized,
        connection: listedConnection([]),
        assertStarting: () => undefined
      })
    ).resolves.toBeNull()
  })
})

describe('acpSessionNotRestoredRow', () => {
  it('builds a warning status row joined to the provider session', () => {
    const rows = acpSessionNotRestoredRow(
      'chat-1',
      'provider-session-1',
      'Mistral Vibe',
      'restore-failed'
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      type: 'item.update',
      item: 'session-not-restored:chat-1',
      lossWarning: true,
      body: { kind: 'status', tone: 'warning' },
      join: { thread: 'provider-session-1' }
    })
  })
})
