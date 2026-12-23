import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { OPENCODE_ACP_DIALECT } from '../../acp/acp-dialects/opencode-dialect'
import type { OpenCodeChildFacts } from '../../foreign-sqlite-readers/opencode-child-facts-result'
import { AcpAuthRequiredError } from '../../acp/transport/acp-errors'
import { acpPromptFailureEnding } from '../../acp/turns/acp-prompt-failure'
import { createOpenCodeAcpConnection, nativePromptError } from './opencode-acp-connection'

// OpenCode's ACP answers a provider.auth failure with a bare auth refusal.
const AUTH_REFUSAL = new AcpAuthRequiredError('provider authentication required', {})

function ending(message: string, status?: number) {
  const failure = {
    inputId: 'msg_01',
    type: 'provider.auth',
    message,
    ...(status === undefined ? {} : { status })
  }
  return acpPromptFailureEnding(OPENCODE_ACP_DIALECT, nativePromptError(failure, AUTH_REFUSAL), 1)
}

describe('nativePromptError', () => {
  it("ends a relay's credit shortfall as the provider's failure", () => {
    const message = 'pre-consume quota failed, user quota: $0.656434, need quota: $0.659410'
    expect(ending(message, 401)).toMatchObject({
      stopReason: 'error',
      providerFailure: true,
      notSignedIn: false,
      failureDetail: message
    })
  })

  it('ends a genuine 401 as not signed in', () => {
    const result = ending('Unauthenticated', 401)
    expect(result.notSignedIn).toBe(true)
    expect(result.providerFailure).toBeUndefined()
  })

  it('ends a provider.auth failure without status as not signed in', () => {
    expect(ending('Authentication required').notSignedIn).toBe(true)
  })
})

// A stand-in agent: each prompt names the children that start a tool call before it answers.
const CHILD_AGENT = `
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  const tool = (child) => send({ method: 'opencode/session/child_update', params: {
    rootSessionId: 'root', childSessionId: child, parentSessionId: 'root', type: 'update',
    update: { sessionUpdate: 'tool_call', toolCallId: child, title: 'run', status: 'pending' } } })
  if (method === 'session/new') {
    if (process.env.EARLY_CHILD) tool(process.env.EARLY_CHILD)
    send({ id, result: { sessionId: 'root' } })
  }
  if (method === 'session/close') send({ id, result: {} })
  if (method !== 'session/prompt') return
  for (const child of params.prompt[0].text.split(' ')) tool(child)
  send({ id, result: { stopReason: 'end_turn' } })
})
`

type Read = {
  sessionIds: readonly string[]
  answer: (found: OpenCodeChildFacts[]) => void
  fail: (error: Error) => void
}

function childAgentConnection(env: Record<string, string> = {}) {
  const reads: Read[] = []
  const reported: unknown[] = []
  const connection = createOpenCodeAcpConnection(
    {
      command: process.execPath,
      args: ['-e', CHILD_AGENT],
      env: { OPENCODE_DB: join(tmpdir(), 'opencode.db'), ...env }
    },
    {
      onExtensionNotification: (method, params) => {
        if (method === 'orca/opencode/child_facts') {
          reported.push(params)
        }
      }
    },
    undefined,
    undefined,
    ({ sessionIds }) => new Promise((answer, fail) => reads.push({ sessionIds, answer, fail }))
  )
  return { connection, reads, reported }
}

describe('OpenCode subagent facts', () => {
  it('reads one batch at a time and reports nothing after close', async () => {
    const { connection, reads, reported } = childAgentConnection()
    try {
      await connection.start({ cwd: tmpdir(), mcpServers: [] })
      await connection.prompt([{ type: 'text', text: 'a' }])
      await connection.prompt([{ type: 'text', text: 'b c b' }])
      expect(reads.map((read) => read.sessionIds)).toEqual([['a']])

      reads[0].answer([{ sessionId: 'a', totalTokens: 1 }])
      await vi.waitFor(() => expect(reads).toHaveLength(2))
      expect(reads[1].sessionIds).toEqual(['b', 'c'])
      expect(reported).toEqual([{ rootSessionId: 'root', childSessionId: 'a', totalTokens: 1 }])
    } finally {
      await connection.close()
    }
    reads[1].answer([{ sessionId: 'b', totalTokens: 2 }])
    await new Promise((resolve) => setImmediate(resolve))
    expect(reported).toHaveLength(1)
  })

  it('retries a failed read once, then reads the next child', async () => {
    const { connection, reads } = childAgentConnection()
    try {
      await connection.start({ cwd: tmpdir(), mcpServers: [] })
      await connection.prompt([{ type: 'text', text: 'a' }])
      reads[0].fail(new Error('busy'))
      await vi.waitFor(() => expect(reads).toHaveLength(2))
      reads[1].fail(new Error('busy'))
      await new Promise((resolve) => setImmediate(resolve))
      await connection.prompt([{ type: 'text', text: 'b' }])
      expect(reads.map((read) => read.sessionIds)).toEqual([['a'], ['a'], ['b']])
    } finally {
      await connection.close()
    }
  })

  it('reads a child named before the session opened, and one closed without a report', async () => {
    const { connection, reads } = childAgentConnection({ EARLY_CHILD: 'early' })
    try {
      await connection.start({ cwd: tmpdir(), mcpServers: [] })
      await vi.waitFor(() => expect(reads).toHaveLength(1))
      reads[0].answer([])
      await connection.closeSession('stopped')
      await vi.waitFor(() => expect(reads).toHaveLength(2))
      expect(reads.map((read) => read.sessionIds)).toEqual([['early'], ['stopped']])
    } finally {
      await connection.close()
    }
  })
})
