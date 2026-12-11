import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'
import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-profiles'
import {
  ORCA_CLOUD_TEAM_SETTINGS,
  orcaCloudTeamPolicySchema
} from '../../../shared/orca-profiles/orca-cloud-team-policy'

export function normalizeCapabilities(value: unknown): OrcaCloudCapabilities {
  if (!value || typeof value !== 'object') {
    return { flags: {}, refreshedAt: Date.now() }
  }
  const record = value as Record<string, unknown>
  const rawFlags = record.flags
  const flags: Record<string, boolean> = {}
  if (rawFlags && typeof rawFlags === 'object' && !Array.isArray(rawFlags)) {
    for (const [key, flag] of Object.entries(rawFlags)) {
      if (typeof flag === 'boolean') {
        flags[key] = flag
      }
    }
  }
  const consoleOrigin =
    typeof record.consoleOrigin === 'string'
      ? cleanCloudServiceOrigin(record.consoleOrigin, false)
      : null
  const teamPolicy =
    flags[ORCA_CLOUD_TEAM_SETTINGS] === true
      ? orcaCloudTeamPolicySchema.safeParse(record.teamPolicy)
      : undefined
  return {
    flags,
    refreshedAt:
      typeof record.refreshedAt === 'number' && Number.isFinite(record.refreshedAt)
        ? record.refreshedAt
        : Date.now(),
    ...(consoleOrigin ? { consoleOrigin } : {}),
    ...(teamPolicy?.success ? { teamPolicy: teamPolicy.data } : {})
  }
}
