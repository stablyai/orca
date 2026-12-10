import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { structuredAgentSessionCreateParams } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { CreateIntentParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import type { RpcContext } from '../../../core'
import { structuredAgentSessionCreateIntentFingerprint } from './structured-agent-session-create-intent'
import {
  attachFingerprintFields,
  type AgentSessionAttachParams
} from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { computeAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import { handleStructuredAgentSessionCreateSupport } from './structured-agent-session-create-handler'

function makeCreateSupportCtx(supported = true) {
  const assertWriters = vi.fn(async () => {})
  const assertFolder = vi.fn(async () => {})
  const seedOptions = vi.fn(() => undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies caller and the four runtime methods read by handleStructuredAgentSessionCreateSupport.
  const ctx = {
    caller: { kind: 'desktop' },
    runtime: {
      getStructuredAgentSessionCreateSupport: vi.fn(async () => ({ supported })),
      assertStructuredAdoptionTerminalWritersExited: assertWriters,
      assertStructuredAdoptionFolder: assertFolder,
      structuredAgentSessionLaunchSeedOptions: seedOptions
    }
  } as unknown as RpcContext
  return { ctx, assertWriters, assertFolder }
}

describe('handleStructuredAgentSessionCreateSupport', () => {
  it('declines resumeFrom with hostUnsupported when the agent has no transcript importer', async () => {
    const { ctx, assertWriters, assertFolder } = makeCreateSupportCtx(true)
    const reply = await handleStructuredAgentSessionCreateSupport(
      {
        worktree: 'id:wt-1',
        agent: 'cursor',
        resumeFrom: { providerSessionId: 'session-1' }
      },
      ctx
    )
    expect(reply).toEqual({ supported: false, reason: 'hostUnsupported' })
    expect(assertWriters).not.toHaveBeenCalled()
    expect(assertFolder).not.toHaveBeenCalled()
  })

  it('admits resumeFrom when the agent registers a transcript importer', async () => {
    const { ctx, assertWriters, assertFolder } = makeCreateSupportCtx(true)
    const reply = await handleStructuredAgentSessionCreateSupport(
      {
        worktree: 'id:wt-1',
        agent: 'copilot',
        resumeFrom: { providerSessionId: 'session-1' }
      },
      ctx
    )
    expect(reply).toEqual({ supported: true })
    expect(assertWriters).toHaveBeenCalledWith('copilot', 'session-1', undefined)
    expect(assertFolder).toHaveBeenCalledWith('id:wt-1', 'copilot', 'session-1')
  })

  it('parses continuedFrom on CreateIntentParams and matches client/host create fingerprints', () => {
    const sourceSessionId = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c4401')
    const newSessionId = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c4402')
    const params = structuredAgentSessionCreateParams({
      sessionId: newSessionId,
      worktree: 'id:wt-1',
      agent: 'claude',
      continuedFrom: { sessionId: sourceSessionId },
      randomUuid: () => '11111111-2222-3333-4444-555555555555',
      now: 1_700_000_000_000
    })
    const parsed = CreateIntentParams.parse(params)
    expect(parsed.continuedFrom).toEqual({ sessionId: sourceSessionId })
    expect(structuredAgentSessionCreateIntentFingerprint(parsed)).toBe(
      params.envelope.payloadFingerprint
    )
    // Changing continuedFrom alters the fingerprint so replays cannot silently drop lineage.
    expect(
      structuredAgentSessionCreateIntentFingerprint({
        ...parsed,
        continuedFrom: undefined
      })
    ).not.toBe(params.envelope.payloadFingerprint)

    // Attach-path replay fingerprint also binds continuedFrom so lineage changes conflict.
    const sourceB = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c4409')
    const sample = agentSessionRecordFixture({ sessionId: newSessionId })
    const baseAttach: AgentSessionAttachParams = {
      envelope: params.envelope,
      location: sample.location,
      provider: 'claude',
      agent: 'claude',
      accountHome: sample.accountHome,
      runtimeKind: 'native'
    }
    const fpA = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.attach',
      sessionId: newSessionId,
      fields: attachFingerprintFields({
        ...baseAttach,
        continuedFrom: { sessionId: sourceSessionId }
      })
    })
    const fpB = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.attach',
      sessionId: newSessionId,
      fields: attachFingerprintFields({ ...baseAttach, continuedFrom: { sessionId: sourceB } })
    })
    const fpNone = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.attach',
      sessionId: newSessionId,
      fields: attachFingerprintFields(baseAttach)
    })
    expect(fpA).not.toBe(fpB)
    expect(fpA).not.toBe(fpNone)
  })
})
