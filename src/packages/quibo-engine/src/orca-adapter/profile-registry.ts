import { OrcaAdapterError, type OrgOrcaProfile } from './types'

export class OrgProfileRegistry {
  private readonly byOrg = new Map<string, OrgOrcaProfile>()
  private readonly byProfileId = new Map<string, string>()
  private readonly byEndpoint = new Map<string, string>()

  constructor(initialProfiles: readonly OrgOrcaProfile[] = []) {
    for (const profile of initialProfiles) {
      this.register(profile)
    }
  }

  register(profile: OrgOrcaProfile): void {
    const orgId = profile.orgId.trim()
    const profileId = profile.profileId.trim()
    const endpoint = profile.endpoint.trim()

    if (!orgId || !profileId || !endpoint) {
      throw new OrcaAdapterError(
        'PROFILE_CONFLICT',
        'orgId, profileId and endpoint must be non-empty.'
      )
    }

    const existingOrgForProfile = this.byProfileId.get(profileId)
    if (existingOrgForProfile && existingOrgForProfile !== orgId) {
      throw new OrcaAdapterError(
        'PROFILE_CONFLICT',
        `Orca profile "${profileId}" is already bound to org "${existingOrgForProfile}" and cannot be shared with "${orgId}".`
      )
    }

    const existingOrgForEndpoint = this.byEndpoint.get(endpoint)
    if (existingOrgForEndpoint && existingOrgForEndpoint !== orgId) {
      throw new OrcaAdapterError(
        'PROFILE_CONFLICT',
        `orcad endpoint "${endpoint}" is already bound to org "${existingOrgForEndpoint}" and cannot be shared with "${orgId}".`
      )
    }

    const previous = this.byOrg.get(orgId)
    if (previous) {
      this.byProfileId.delete(previous.profileId)
      this.byEndpoint.delete(previous.endpoint)
    }

    const normalized: OrgOrcaProfile = {
      orgId,
      profileId,
      endpoint,
      maxWorkers: Math.max(1, Math.min(5, Math.floor(profile.maxWorkers)))
    }
    this.byOrg.set(orgId, normalized)
    this.byProfileId.set(profileId, orgId)
    this.byEndpoint.set(endpoint, orgId)
  }

  resolve(orgId: string): OrgOrcaProfile {
    const profile = this.byOrg.get(orgId)
    if (!profile) {
      throw new OrcaAdapterError(
        'ORG_NOT_MAPPED',
        `Organization "${orgId}" has no mapped Orca profile.`
      )
    }
    return profile
  }

  list(): readonly OrgOrcaProfile[] {
    return Array.from(this.byOrg.values())
  }
}
