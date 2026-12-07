import { expect, it } from 'vitest'
import {
  ACP_PROTOCOL_VERSION,
  NewSessionRequestSchema,
  type InitializeResponse,
  type McpCapabilities,
  type McpServer
} from '../generated/acp-protocol.generated'
import { AcpAgentError } from '../transport/acp-errors'
import { setupAcpSession } from './acp-session-setup'

const INITIALIZED: InitializeResponse = {
  protocolVersion: ACP_PROTOCOL_VERSION,
  agentCapabilities: {
    loadSession: true,
    sessionCapabilities: { resume: {} }
  },
  authMethods: [
    { id: 'oauth-personal', name: 'Google' },
    { id: 'gemini-api-key', name: 'Gemini API key' }
  ]
}

it('authenticates before resuming a session when authenticateBeforeSession is set', async () => {
  const calls: { method: string; params: unknown }[] = []
  const started = await setupAcpSession(
    INITIALIZED,
    {
      cwd: '/workspace',
      mcpServers: [],
      sessionId: 'conv-1',
      resumePreference: 'resume',
      authMethodId: 'gemini-api-key',
      authenticateBeforeSession: true
    },
    async (method, params, schema) => {
      calls.push({ method, params })
      if (method === 'authenticate') {
        return schema.parse({})
      }
      return schema.parse({})
    }
  )
  expect(started.kind).toBe('resume')
  expect(calls.map((call) => call.method)).toEqual(['authenticate', 'session/resume'])
  expect(calls[0]!.params).toEqual({ methodId: 'gemini-api-key' })
})

it('refuses before opening a session when the required auth method is not advertised', async () => {
  const calls: string[] = []
  await expect(
    setupAcpSession(
      { ...INITIALIZED, authMethods: [{ id: 'oauth-personal', name: 'Google' }] },
      {
        cwd: '/workspace',
        mcpServers: [],
        sessionId: 'conv-1',
        authMethodId: 'gemini-api-key',
        authenticateBeforeSession: true,
        authMethodUnavailableMessage: 'Update Antigravity.'
      },
      async (method, _params, schema) => {
        calls.push(method)
        return schema.parse({})
      }
    )
  ).rejects.toThrow('Update Antigravity.')
  expect(calls).toEqual([])
})

it('never falls back to session/load when session/resume fails even if loadSession is advertised', async () => {
  const calls: string[] = []
  const resumeError = new AcpAgentError(
    -32603,
    'Failed to read session conv-1; retry, or load it with session/load'
  )
  await expect(
    setupAcpSession(
      INITIALIZED,
      { cwd: '/workspace', mcpServers: [], sessionId: 'conv-1', resumePreference: 'resume' },
      async (method) => {
        calls.push(method)
        throw resumeError
      }
    )
  ).rejects.toBe(resumeError)
  expect(calls).toEqual(['session/resume'])
})

it('opens a session with only the MCP transports the agent advertises', async () => {
  const orca: McpServer = {
    type: 'http',
    name: 'orca',
    url: 'http://127.0.0.1:9477/api/v1/agent/mcp',
    headers: []
  }
  const figma: McpServer = { name: 'figma', command: '/opt/figma-mcp', args: [], env: [] }
  const events: McpServer = {
    type: 'sse',
    name: 'events',
    url: 'http://127.0.0.1:9/sse',
    headers: []
  }
  const open = async (
    mcpCapabilities: McpCapabilities | undefined,
    sessionId?: string,
    assumedMcpTransports?: readonly ('http' | 'sse')[]
  ): Promise<string[]> => {
    let sent: string[] = []
    let rawParams: unknown
    await setupAcpSession(
      { ...INITIALIZED, agentCapabilities: { ...INITIALIZED.agentCapabilities, mcpCapabilities } },
      { cwd: '/workspace', mcpServers: [orca, figma, events], sessionId, assumedMcpTransports },
      async (_method, params, schema) => {
        rawParams = params
        const { mcpServers } = NewSessionRequestSchema.parse(params)
        sent = mcpServers.map((server) => server.name)
        return schema.parse({ sessionId: 'sess-1' })
      }
    )
    expect(rawParams).not.toHaveProperty('assumedMcpTransports')
    return sent
  }
  expect(await open(undefined)).toEqual(['orca', 'figma', 'events'])
  expect(await open({})).toEqual(['figma'])
  expect(await open({}, 'conv-1')).toEqual(['figma'])
  expect(await open({ http: true })).toEqual(['orca', 'figma'])
  expect(await open({}, undefined, ['http'])).toEqual(['orca', 'figma'])
  expect(await open({ http: false, sse: false }, 'conv-1', ['http', 'sse'])).toEqual([
    'orca',
    'figma',
    'events'
  ])
})
