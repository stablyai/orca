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

it('does not fall back to session/load on resource-not-found, temporary, or auth errors from session/resume', async () => {
  for (const error of [
    new AcpAgentError(-32002, 'Conversation not found'),
    new AcpAgentError(-32603, 'session_busy'),
    new AcpAuthRequiredError('Sign in required')
  ]) {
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
  }
})
