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

type CreateSupportPlace = string | { repo: string }

function makeCreateSupportCtx(
  getCreateSupport: (place: CreateSupportPlace) => Promise<{ supported: boolean }> = async () => ({
    supported: true
  }),
  seedOptions: () => unknown = () => undefined
) {
  const assertWriters = vi.fn(async () => {})
  const assertFolder = vi.fn(async () => {})
  const getStructuredAgentSessionCreateSupport = vi.fn(getCreateSupport)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies caller and the four runtime methods read by handleStructuredAgentSessionCreateSupport.
  const ctx = {
    caller: { kind: 'desktop' },
    runtime: {
      getStructuredAgentSessionCreateSupport,
      assertStructuredAdoptionTerminalWritersExited: assertWriters,
      assertStructuredAdoptionFolder: assertFolder,
      structuredAgentSessionLaunchSeedOptions: vi.fn(seedOptions),
      openAgentSessionRecordStore: vi.fn(async () => ({}))
    }
  } as unknown as RpcContext
  return {
    ctx,
    assertWriters,
    assertFolder,
    getCreateSupport: getStructuredAgentSessionCreateSupport
  }
}

describe('handleStructuredAgentSessionCreateSupport', () => {
  it('declines resumeFrom with hostUnsupported when the agent has no transcript importer', async () => {
    const { ctx, assertWriters, assertFolder } = makeCreateSupportCtx()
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
    const { ctx, assertWriters, assertFolder } = makeCreateSupportCtx()
    const reply = await handleStructuredAgentSessionCreateSupport(
      {
        worktree: 'id:wt-1',
        agent: 'copilot',
        resumeFrom: { providerSessionId: 'session-1' }
      },
      ctx
    )
    expect(reply).toEqual({ supported: true })
    expect(ctx.runtime.getStructuredAgentSessionCreateSupport).toHaveBeenCalledWith(
      'id:wt-1',
      'copilot',
      { resumesConversation: true }
    )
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

  it('falls back to repo-scoped createSupport when a path: selector is ambiguous without resumeFrom', async () => {
    const { ctx, getCreateSupport } = makeCreateSupportCtx(
      async (place) => {
        if (typeof place === 'string') {
          throw new Error('selector_ambiguous')
        }
        return { supported: true }
      },
      () => ({ model: 'gemini-4-neon' })
    )

    const reply = await handleStructuredAgentSessionCreateSupport(
      { worktree: 'path:/data/app/kn', agent: 'antigravity' },
      ctx
    )
    expect(reply).toEqual({ supported: true, seedOptions: { model: 'gemini-4-neon' } })
    expect(getCreateSupport).toHaveBeenNthCalledWith(1, 'path:/data/app/kn', 'antigravity', {
      resumesConversation: false
    })
    expect(getCreateSupport).toHaveBeenNthCalledWith(
      2,
      { repo: 'path:/data/app/kn' },
      'antigravity',
      { resumesConversation: false }
    )
  })

  it.each([
    {
      name: 'resumeFrom',
      params: {
        worktree: 'path:/data/app/kn',
        agent: 'copilot' as const,
        resumeFrom: { providerSessionId: 'session-1' }
      },
      calls: 1
    },
    {
      name: 'a non-path selector',
      params: { worktree: 'name:kn', agent: 'antigravity' as const },
      calls: 1
    },
    {
      name: 'an unresolvable repo',
      params: { worktree: 'path:/missing/repo', agent: 'antigravity' as const },
      calls: 2
    }
  ])('preserves selector_ambiguous for $name', async ({ params, calls }) => {
    const { ctx, getCreateSupport } = makeCreateSupportCtx(async (place) => {
      throw new Error(typeof place === 'string' ? 'selector_ambiguous' : 'repo_not_found')
    })

    await expect(handleStructuredAgentSessionCreateSupport(params, ctx)).rejects.toThrow(
      'selector_ambiguous'
    )
    expect(getCreateSupport).toHaveBeenCalledTimes(calls)
  })
})
