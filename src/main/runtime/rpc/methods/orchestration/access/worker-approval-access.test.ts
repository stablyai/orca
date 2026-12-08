import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { RpcContext } from '../../../core'
import type { RpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import { workerApprovalAccess } from './worker-approval-access'

const PERSON_CLIENT = ['orchestration.person-approvals.v1']

const allow = (
  caller: RpcCallerIdentity,
  clientCapabilities: readonly string[] = PERSON_CLIENT,
  orchestrationCaller?: RpcContext['orchestrationCaller'],
  clientKind: RpcContext['clientKind'] = 'runtime',
  reason?: string
) =>
  workerApprovalAccess({
    params: { dispatch: 'ctx_1', prompt: 'apr_1', decision: 'allow', reason },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only these fields.
    ctx: {
      caller,
      clientCapabilities,
      clientKind,
      orchestrationCaller,
      runtime: { coordinatorApprovalsEnabled: () => false }
    } as unknown as RpcContext,
    caller: undefined
  })

describe('worker approval access', () => {
  it('lets a person on a paired window or phone allow a worker prompt', () => {
    expect(allow({ kind: 'paired-device', deviceId: 'laptop-1' })).toEqual({
      answeredBy: 'person',
      reason: null
    })
    // A phone app that predates the window's claim is still the person.
    expect(allow({ kind: 'paired-device', deviceId: 'phone-1' }, [], undefined, 'mobile')).toEqual({
      answeredBy: 'person',
      reason: null
    })
  })

  it("refuses an agent's allow that arrives over a pairing", () => {
    expect(() => allow({ kind: 'paired-device', deviceId: 'laptop-1', agent: true })).toThrow(
      /Only a person can allow apr_1/
    )
    // An orca CLI from before the agent flag declares nothing.
    expect(() => allow({ kind: 'paired-device', deviceId: 'laptop-1' }, [])).toThrow(
      /Only a person can allow apr_1/
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `kind` is read.
    const peer = { kind: 'peer' } as unknown as RpcContext['orchestrationCaller']
    expect(() =>
      allow({ kind: 'paired-device', deviceId: 'laptop-1' }, PERSON_CLIENT, peer)
    ).toThrow(/Only a person can allow apr_1/)
  })

  it('honors a paired runtime coordinator-approvals flag with a reason, and strips cleanly on older receivers', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `kind` and `coordinatorApprovalsEnabled` are read.
    const peerWithFlag = {
      kind: 'peer',
      coordinatorApprovalsEnabled: true
    } as unknown as RpcContext['orchestrationCaller']
    expect(
      allow(
        { kind: 'paired-device', deviceId: 'laptop-1' },
        PERSON_CLIENT,
        peerWithFlag,
        'runtime',
        'Matches plan.'
      )
    ).toEqual({ answeredBy: 'coordinator', reason: 'Matches plan.' })
    // Still requires a reason and a non-agent paired runtime transport.
    expect(() =>
      allow({ kind: 'paired-device', deviceId: 'laptop-1' }, PERSON_CLIENT, peerWithFlag)
    ).toThrow(/Only a person can allow apr_1/)
    expect(() =>
      allow(
        { kind: 'paired-device', deviceId: 'laptop-1', agent: true },
        PERSON_CLIENT,
        peerWithFlag,
        'runtime',
        'Spoofed.'
      )
    ).toThrow(/Only a person can allow apr_1/)

    // Older B's RemoteOwnedPeerRun schema (without the optional flag) strips it without error.
    const olderPeerRunSchema = z.object({
      runId: z.string().min(1).max(256),
      conversationId: z.string().min(1).max(256),
      label: z.string().min(1).max(256)
    })
    expect(
      olderPeerRunSchema.parse({
        runId: 'run_1',
        conversationId: 'peerconv_1',
        label: 'Local Desktop',
        coordinatorApprovalsEnabled: true
      })
    ).toEqual({ runId: 'run_1', conversationId: 'peerconv_1', label: 'Local Desktop' })
  })
})
