import {
  OrcaAdapterError,
  type HumanGateKind,
  type OrcaCaller,
  type OrcaOperation,
  type OrcaRole
} from './types'

/**
 * Least-privilege policy enforced in quibo-engine before any RPC reaches orcad.
 * Replaces Orca Bots' full-access default: external/unverified callers are denied
 * everything, Slack members are read-only, and human gates require an owner's
 * signed Postgres approval ID.
 */
export const ROLE_PERMISSIONS: Readonly<Record<OrcaRole, ReadonlySet<OrcaOperation>>> = {
  anonymous: new Set<OrcaOperation>(),
  viewer: new Set<OrcaOperation>(['read']),
  'slack-member': new Set<OrcaOperation>(['read']),
  'bot-worker': new Set<OrcaOperation>(['read', 'dispatch-work']),
  member: new Set<OrcaOperation>(['read', 'dispatch-work']),
  owner: new Set<OrcaOperation>([
    'read',
    'dispatch-work',
    'manage-bots',
    'manage-automations',
    'manage-accounts',
    'approve-gate'
  ])
}

export type PermissionCheckInput = {
  readonly caller: OrcaCaller
  readonly targetOrgId: string
  readonly operation: OrcaOperation
  readonly gate?: {
    readonly kind: HumanGateKind
    readonly signedApprovalId?: string | null
  }
}

export function assertOrcaPermission(input: PermissionCheckInput): void {
  const { caller, targetOrgId, operation, gate } = input

  if (!caller.orgId || caller.orgId !== targetOrgId) {
    throw new OrcaAdapterError(
      'FORBIDDEN_CROSS_ORG',
      `Caller in org "${caller.orgId}" cannot perform "${operation}" on org "${targetOrgId}".`
    )
  }

  const allowed = ROLE_PERMISSIONS[caller.role]
  if (!allowed || !allowed.has(operation)) {
    throw new OrcaAdapterError(
      'FORBIDDEN_ROLE',
      `Role "${caller.role}" (${caller.source}) is not allowed to perform "${operation}".`
    )
  }

  if (operation === 'approve-gate') {
    const signedId = gate?.signedApprovalId?.trim()
    if (!signedId) {
      throw new OrcaAdapterError(
        'SIGNED_APPROVAL_REQUIRED',
        `Human gate "${gate?.kind ?? 'unknown'}" requires a signed Postgres approval ID.`
      )
    }
  }
}
