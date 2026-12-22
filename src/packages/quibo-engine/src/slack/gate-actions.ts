import type { OrcaAdapter } from '../orca-adapter/adapter'
import { OrcaAdapterError, type HumanGateKind } from '../orca-adapter/types'
import type { SlackMemberMap } from './member-map'

export type SlackGateActionPayload = {
  readonly teamId: string
  readonly slackUserId: string
  readonly orgId: string
  readonly gateId: string
  readonly kind: HumanGateKind
  readonly decision: 'approve' | 'reject'
}

export type RecordSignedApproval = (input: {
  readonly orgId: string
  readonly memberId: string
  readonly gateId: string
  readonly kind: HumanGateKind
  readonly decision: 'approve' | 'reject'
}) => Promise<string> | string

export type SlackGateActionHandlerOptions = {
  readonly adapter: OrcaAdapter
  readonly memberMap: SlackMemberMap
  readonly recordSignedApproval: RecordSignedApproval
}

/**
 * Handles Slack interactive gate approvals:
 * 1) resolves caller via deny-by-default SlackMemberMap,
 * 2) requires role === 'owner' before recording a signed approval,
 * 3) records the signed approval first, then calls adapter.resolveHumanGate.
 */
export class SlackGateActionHandler {
  private readonly adapter: OrcaAdapter
  private readonly memberMap: SlackMemberMap
  private readonly recordSignedApproval: RecordSignedApproval

  constructor(options: SlackGateActionHandlerOptions) {
    this.adapter = options.adapter
    this.memberMap = options.memberMap
    this.recordSignedApproval = options.recordSignedApproval
  }

  async handle(
    payload: SlackGateActionPayload
  ): Promise<{ signedApprovalId: string; result: unknown }> {
    const caller = this.memberMap.resolveCaller(payload.teamId, payload.slackUserId, payload.orgId)
    if (caller.role !== 'owner' || caller.orgId !== payload.orgId) {
      throw new OrcaAdapterError(
        'FORBIDDEN_ROLE',
        `Slack user "${payload.slackUserId}" (role="${caller.role}") cannot resolve human gate "${payload.gateId}" in org "${payload.orgId}"`
      )
    }

    const signedApprovalId = await this.recordSignedApproval({
      orgId: payload.orgId,
      memberId: caller.memberId,
      gateId: payload.gateId,
      kind: payload.kind,
      decision: payload.decision
    })

    const result = await this.adapter.resolveHumanGate(caller, payload.orgId, {
      gateId: payload.gateId,
      kind: payload.kind,
      decision: payload.decision,
      signedApprovalId
    })

    return { signedApprovalId, result }
  }
}
