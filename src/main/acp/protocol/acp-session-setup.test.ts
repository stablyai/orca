import { expect, it } from 'vitest'
import { ACP_PROTOCOL_VERSION, type InitializeResponse } from '../generated/acp-protocol.generated'
import { AcpAgentError, AcpAuthRequiredError } from '../transport/acp-errors'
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

it('falls back to session/load when session/resume fails with a non-404 agent error and loadSession is advertised', async () => {
  const calls: string[] = []
  const started = await setupAcpSession(
    INITIALIZED,
    { cwd: '/workspace', mcpServers: [], sessionId: 'conv-1', resumePreference: 'resume' },
    async (method, _params, schema) => {
      calls.push(method)
      if (method === 'session/resume') {
        throw new AcpAgentError(
          -32603,
          'Failed to read session conv-1; retry, or load it with session/load'
        )
      }
      return schema.parse({})
    }
  )
  expect(started.kind).toBe('load')
  expect(calls).toEqual(['session/resume', 'session/load'])
})

it.each([
  ['resource-not-found', new AcpAgentError(-32002, 'Conversation not found')],
  ['temporary', new AcpAgentError(-32603, 'session_busy')],
  ['auth', new AcpAuthRequiredError('Sign in required')]
])('does not fall back to session/load on %s error from session/resume', async (_label, error) => {
  const calls: string[] = []
  await expect(
    setupAcpSession(
      { ...INITIALIZED, authMethods: [] },
      { cwd: '/workspace', mcpServers: [], sessionId: 'conv-1', resumePreference: 'resume' },
      async (method) => {
        calls.push(method)
        throw error
      }
    )
  ).rejects.toThrow(error.message)
  expect(calls).toEqual(['session/resume'])
})

it('preserves the session/resume error as cause when fallback session/load also fails', async () => {
  const resumeError = new AcpAgentError(-32603, 'Failed to read session conv-1')
  const loadError = new AcpAgentError(-32603, 'session/load also failed')
  const thrown = await setupAcpSession(
    INITIALIZED,
    { cwd: '/workspace', mcpServers: [], sessionId: 'conv-1', resumePreference: 'resume' },
    async (method) => {
      throw method === 'session/resume' ? resumeError : loadError
    }
  ).catch((error: unknown) => error)
  expect(thrown).toBe(loadError)
  expect(thrown instanceof Error ? thrown.cause : undefined).toBe(resumeError)
})

it('propagates received callback rejection and temporary errors from fallback session/load', async () => {
  const backendChanged = new Error('backend-changed')
  await expect(
    setupAcpSession(
      INITIALIZED,
      { cwd: '/workspace', mcpServers: [], sessionId: 'conv-1', resumePreference: 'resume' },
      async (method, _params, schema, received) => {
        if (method === 'session/resume') {
          throw new AcpAgentError(-32603, 'Failed to read session conv-1')
        }
        const parsed = schema.parse({})
        received?.(parsed)
        return parsed
      },
      () => {
        throw backendChanged
      }
    )
  ).rejects.toBe(backendChanged)

  const busy = new AcpAgentError(-32603, 'session_busy')
  await expect(
    setupAcpSession(
      INITIALIZED,
      { cwd: '/workspace', mcpServers: [], sessionId: 'conv-1', resumePreference: 'resume' },
      async (method) => {
        throw method === 'session/resume'
          ? new AcpAgentError(-32603, 'Failed to read session conv-1')
          : busy
      }
    )
  ).rejects.toBe(busy)
})
