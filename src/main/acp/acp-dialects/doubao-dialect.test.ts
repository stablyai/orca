import { describe, expect, it } from 'vitest'
import { AcpAgentError } from '../transport/acp-errors'
import { DOUBAO_ACP_DIALECT as dialect } from './doubao-dialect'

describe('DOUBAO_ACP_DIALECT', () => {
  it('asks for form elicitation and names its permission selector', () => {
    expect(dialect.clientCapabilities).toEqual({ elicitation: { form: {} } })
    expect(dialect.permissionConfig).toEqual({
      category: '_permissions',
      defaultId: '_permissions'
    })
  })

  it('recognizes the sign-in refusal', () => {
    expect(
      dialect.authenticationRequired?.(
        new AcpAgentError(-32000, 'Run doubao login in a terminal and reconnect.')
      )
    ).toBe(true)
    expect(
      dialect.authenticationRequired?.(
        new AcpAgentError(-32000, 'Request failed', { reason: 'login_required' })
      )
    ).toBe(true)
    expect(dialect.authenticationRequired?.(new AcpAgentError(-32603, 'Model unavailable'))).toBe(
      false
    )
  })

  it('recognizes a lost session by its id or wording', () => {
    expect(
      dialect.sessionLost?.(
        new AcpAgentError(-32002, 'Resource not found', { sessionId: 'session-1' }),
        'session-1'
      )
    ).toBe(true)
    expect(
      dialect.sessionLost?.(
        new AcpAgentError(-32002, 'Resource not found', { sessionId: 'other' }),
        'session-1'
      )
    ).toBe(false)
    expect(
      dialect.sessionLost?.(
        new AcpAgentError(-32603, 'Session not found or has been deleted.'),
        'session-1'
      )
    ).toBe(true)
  })

  it('tells a session in another folder from other invalid parameters', () => {
    expect(
      dialect.sessionInOtherFolder?.(
        new AcpAgentError(
          -32602,
          'Invalid params: The session belongs to a different working directory.'
        ),
        'session-1',
        '/tmp/other'
      )
    ).toBe(true)
    expect(
      dialect.sessionInOtherFolder?.(
        new AcpAgentError(-32602, 'Invalid params: Unknown model.'),
        'session-1',
        '/tmp'
      )
    ).toBe(false)
  })

  it('keeps a session that is already open and reports a busy mode write', () => {
    const alreadyOpen = new AcpAgentError(-32901, 'The session is busy.', {
      reason: 'session_already_open'
    })
    expect(dialect.reopenRefusedKeepSession?.(alreadyOpen)).toBe(true)
    expect(dialect.modeChangeBusy?.(alreadyOpen)).toBe(false)

    const busy = new AcpAgentError(-32901, 'The session is busy.', { reason: 'session_busy' })
    expect(dialect.modeChangeBusy?.(busy)).toBe(true)
    expect(dialect.reopenRefusedKeepSession?.(busy)).toBe(false)
  })

  it('names the MCP server whose start failed and cleans error prefixes', () => {
    const failure = new AcpAgentError(-32603, 'Internal error: MCP server startup failed.', {
      reason: 'mcp_server_start_failed',
      servers: [
        { name: 'ready', state: 'READY', errorCode: null },
        { name: 'orca', state: 'FAILED', errorCode: 'HELPER_UNAVAILABLE' }
      ]
    })
    expect(dialect.startupMcpServerFailure?.(failure)).toBe('orca')
    expect(dialect.promptErrorDetail?.(failure)).toBe(
      'MCP server startup failed. (mcp_server_start_failed)'
    )
    expect(
      dialect.startupMcpServerFailure?.(
        new AcpAgentError(-32603, 'MCP server startup failed.', {
          servers: [{ name: 'orca', state: 'READY' }]
        })
      )
    ).toBeUndefined()
  })
})
