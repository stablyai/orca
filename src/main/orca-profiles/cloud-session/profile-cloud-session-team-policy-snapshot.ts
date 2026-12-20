import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeSecureJsonFile } from '../../../shared/secure-storage/secure-file'
import { getGoverningTeamCapabilities } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import type {
  OrcaCloudCapabilities,
  OrcaCloudOrgSummary
} from '../../../shared/orca-profiles/orca-profiles'
import { getOrcaProfileDirectory } from '../profile-storage-paths'
import type { OrcaCloudSession } from './profile-cloud-session-store'

// A refused rotation discards the spent session file; without this token-free snapshot the
// Team's explicit denials would vanish on restart until the next sign-in.
function getTeamPolicySnapshotPath(profileId: string, userDataPath: string): string {
  return join(getOrcaProfileDirectory(profileId, userDataPath), 'account-team-policy.json')
}

export function removeTeamPolicySnapshot(profileId: string, userDataPath: string): void {
  try {
    rmSync(getTeamPolicySnapshotPath(profileId, userDataPath), { force: true })
  } catch {
    // Best effort: a stale snapshot expires on its own and stays identity-bound.
  }
}

export function preserveTeamPolicySnapshot(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession
): void {
  try {
    if (!session.identity || !getGoverningTeamCapabilities(session.capabilities)) {
      removeTeamPolicySnapshot(profileId, userDataPath)
      return
    }
    writeSecureJsonFile(getTeamPolicySnapshotPath(profileId, userDataPath), {
      version: 1,
      profileId,
      userId: session.identity.userId,
      cloudProfileId: session.identity.cloudProfileId,
      expiresAt: session.expiresAt,
      capabilities: session.capabilities,
      organizations: session.organizations ?? []
    })
  } catch {
    // Best effort: losing the snapshot only loses post-restart enforcement, never tokens.
  }
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readTeamPolicySnapshotSession(
  profileId: string,
  userDataPath: string
): OrcaCloudSession | undefined {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(getTeamPolicySnapshotPath(profileId, userDataPath), 'utf-8')
    )
    if (!isRecordValue(parsed) || parsed.version !== 1 || parsed.profileId !== profileId) {
      return undefined
    }
    const { userId, cloudProfileId, expiresAt, capabilities } = parsed
    if (
      typeof userId !== 'string' ||
      !userId ||
      typeof cloudProfileId !== 'string' ||
      !cloudProfileId ||
      typeof expiresAt !== 'number' ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now()
    ) {
      removeTeamPolicySnapshot(profileId, userDataPath)
      return undefined
    }
    if (
      !isRecordValue(capabilities) ||
      !isRecordValue(capabilities.flags) ||
      typeof capabilities.refreshedAt !== 'number' ||
      !Number.isFinite(capabilities.refreshedAt) ||
      !Object.values(capabilities.flags).every((flag) => typeof flag === 'boolean')
    ) {
      return undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fields above are runtime-checked; teamPolicy is rechecked by getGoverningTeamCapabilities below
    const validatedCapabilities = capabilities as unknown as OrcaCloudCapabilities
    if (!getGoverningTeamCapabilities(validatedCapabilities)) {
      return undefined
    }
    const organizations = Array.isArray(parsed.organizations)
      ? parsed.organizations.filter(
          (org): org is OrcaCloudOrgSummary =>
            isRecordValue(org) && typeof org.orgId === 'string' && typeof org.name === 'string'
        )
      : undefined
    return {
      accessToken: '',
      refreshToken: '',
      expiresAt,
      capabilities: validatedCapabilities,
      organizations,
      identity: { userId, cloudProfileId }
    }
  } catch {
    return undefined
  }
}
