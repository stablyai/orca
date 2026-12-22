import { describe, expect, it, vi } from 'vitest'
import { DSH_ACP_DIALECT } from '../../acp-dialects/dsh-dialect'
import { AcpAgentError } from '../../transport/acp-errors'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { reopenAcpSession } from './acp-session-reopen-failure'

describe('reopenAcpSession', () => {
  it('shows DSH permission refusal detail as a person-facing start failure', async () => {
    const error = new AcpAgentError(
      -32603,
      'DSH cannot apply this permission to the saved session. Switch to Ask or start a new chat.'
    )
    const failure = await reopenAcpSession({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reopenAcpSession reads only the resume identity and mayBeUnsaved.
      resume: {
        sessionId: 'saved-1',
        key: 'key-1',
        cursor: undefined,
        mayBeUnsaved: async () => false
      } as NonNullable<Parameters<typeof reopenAcpSession>[0]['resume']>,
      dialect: DSH_ACP_DIALECT,
      cwd: '/tmp/project',
      initialized: { protocolVersion: 0 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: withAcpStartupDiagnostic reads only stderrTail from the connection.
      connection: { stderrTail: () => '' } as Parameters<typeof reopenAcpSession>[0]['connection'],
      assertStarting: () => {},
      abandoned: () => false,
      signal: new AbortController().signal,
      now: () => 1,
      warn: vi.fn(),
      reopenIn: async () => {
        throw error
      }
    }).then(
      () => null,
      (caught: unknown) => caught
    )

    expect(failure).toBeInstanceOf(AgentSessionStartFailure)
    if (!(failure instanceof AgentSessionStartFailure)) {
      throw failure
    }
    const fact = failure.fact
    expect(fact.kind).toBe('providerRejected')
    expect(fact.detail).toEqual({
      audience: 'person',
      text: 'DSH cannot apply this permission to the saved session. Switch to Ask or start a new chat.'
    })
  })
})
