import { assertNoOrcaCloud, type OrcaProfileCloudStatus } from './cloud-guard'
import { OrgProfileRegistry } from './profile-registry'
import type { OrgOrcaProfile } from './types'

export type OrgProfileDefinition = OrgOrcaProfile & {
  readonly label: string
  readonly claudeAccountPool: string
}

export const DEFAULT_ORG_PROFILES: readonly OrgProfileDefinition[] = [
  {
    orgId: 'learning-heroes',
    profileId: 'lh-prod',
    endpoint: 'ws://127.0.0.1:17741',
    maxWorkers: 3,
    label: 'Learning Heroes Production',
    claudeAccountPool: 'lh'
  },
  {
    orgId: 'quibo-personal',
    profileId: 'qb-personal',
    endpoint: 'ws://127.0.0.1:17742',
    maxWorkers: 2,
    label: 'Quibo Personal',
    claudeAccountPool: 'personal'
  }
] as const

export const MAX_TOTAL_MINI_WORKERS = 5

export type BootstrapOrgProfilesOptions = {
  readonly profiles?: readonly OrgProfileDefinition[]
  readonly getProfileCloudStatus: (
    profileId: string
  ) => Promise<OrcaProfileCloudStatus> | OrcaProfileCloudStatus
}

export type BootstrappedOrgProfiles = {
  readonly registry: OrgProfileRegistry
  readonly profiles: ReadonlyMap<string, OrgProfileDefinition>
}

/**
 * Registers isolated per-org Orca profiles (defaulting to lh-prod and qb-personal)
 * and enforces the zero-Orca-Cloud guard + mini worker budget before any profile
 * becomes active.
 */
export async function bootstrapOrgProfiles(
  options: BootstrapOrgProfilesOptions
): Promise<BootstrappedOrgProfiles> {
  const definitions = options.profiles ?? DEFAULT_ORG_PROFILES
  const totalWorkers = definitions.reduce((sum, item) => sum + item.maxWorkers, 0)
  if (totalWorkers > MAX_TOTAL_MINI_WORKERS) {
    throw new Error(
      `Combined maxWorkers (${totalWorkers}) exceeds Mac mini limit (${MAX_TOTAL_MINI_WORKERS})`
    )
  }

  const registry = new OrgProfileRegistry()
  const profiles = new Map<string, OrgProfileDefinition>()

  for (const def of definitions) {
    const cloudStatus = await options.getProfileCloudStatus(def.profileId)
    assertNoOrcaCloud(cloudStatus)
    registry.register({
      orgId: def.orgId,
      profileId: def.profileId,
      endpoint: def.endpoint,
      maxWorkers: def.maxWorkers
    })
    profiles.set(def.orgId, def)
  }

  return { registry, profiles }
}
