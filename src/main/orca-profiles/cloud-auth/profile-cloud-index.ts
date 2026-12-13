import { getGoverningTeamCapabilities } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type {
  OrcaProfileCloudSummary,
  OrcaProfileListState,
  OrcaProfileSummary
} from '../../../shared/orca-profiles/orca-profiles'
import { sanitizeProfileName } from '../profile-index-schema'
import { loadOrCreateProfileIndex, writeProfileIndex } from '../profile-index-store'
import { getOrcaProfileDirectory, getOrcaProfileIndexPath } from '../profile-storage-paths'
import {
  artifactCloudCleanupNeedsCommit,
  commitArtifactCloudCleanup,
  completeArtifactCloudCleanupIfCommitted,
  prepareArtifactCloudCleanup
} from './profile-artifact-cloud-cleanup'

export type CreateCloudLinkedOrcaProfileRecordResult = OrcaProfileListState & {
  profile: OrcaProfileSummary
}

function profileInitial(name: string): string {
  return (name.match(/[A-Za-z0-9]/)?.[0] ?? 'C').toUpperCase()
}

function withAgentCliLock(
  profileId: string,
  cloud: OrcaProfileCloudSummary,
  caps?: OrcaCloudCapabilities,
  previous?: OrcaProfileCloudSummary
): OrcaProfileCloudSummary {
  const { lastAgentCliLock: _ignored, ...summary } = cloud
  const { userId, cloudProfileId } = summary
  const prior =
    previous?.userId === userId && previous.cloudProfileId === cloudProfileId
      ? previous.lastAgentCliLock
      : undefined
  if (!caps) {
    return prior ? { ...summary, lastAgentCliLock: prior } : summary
  }
  const team = getGoverningTeamCapabilities(caps)
  const mode = !team
    ? 'not_governed'
    : caps.refreshedAtSource === 'server'
      ? (team.teamPolicy?.agentCliUpdateMode ?? 'unknown')
      : 'unknown'
  return { ...summary, lastAgentCliLock: { profileId, userId, cloudProfileId, mode } }
}

function toCloudLinkedProfile(
  profile: OrcaProfileSummary,
  cloud: OrcaProfileCloudSummary,
  now: number
): OrcaProfileSummary {
  return {
    ...profile,
    kind: 'cloud-linked',
    cloud,
    updatedAt: now,
    lastOpenedAt: now
  }
}

function toLocalProfile(profile: OrcaProfileSummary, now: number): OrcaProfileSummary {
  const { cloud: _cloud, ...localProfile } = profile
  return {
    ...localProfile,
    kind: 'local',
    updatedAt: now,
    lastOpenedAt: now
  }
}

function reconcileCurrentArtifactCloudCleanup(
  profileId: string,
  userDataPath: string,
  currentCloud: OrcaProfileCloudSummary | undefined
): void {
  completeArtifactCloudCleanupIfCommitted(profileId, userDataPath, currentCloud)
  if (!artifactCloudCleanupNeedsCommit(profileId, userDataPath, currentCloud)) {
    return
  }
  commitArtifactCloudCleanup(profileId, userDataPath, currentCloud)
  completeArtifactCloudCleanupIfCommitted(profileId, userDataPath, currentCloud)
}

export function createCloudLinkedOrcaProfileRecord(
  cloud: OrcaProfileCloudSummary,
  args: { name?: string; capabilities?: OrcaCloudCapabilities },
  userDataPath: string
): CreateCloudLinkedOrcaProfileRecordResult {
  const index = loadOrCreateProfileIndex(userDataPath)
  const now = Date.now()
  const fallbackName = cloud.activeOrgName ?? cloud.displayName ?? cloud.email
  const name = sanitizeProfileName(args.name, fallbackName)
  const id = `cloud-${randomUUID()}`
  const profile: OrcaProfileSummary = {
    id,
    name,
    avatar: {
      kind: 'initials',
      initials: profileInitial(name),
      color: 'neutral'
    },
    kind: 'cloud-linked',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    cloud: withAgentCliLock(id, cloud, args.capabilities)
  }
  const nextIndex = {
    ...index,
    profiles: [...index.profiles, profile]
  }
  mkdirSync(getOrcaProfileDirectory(profile.id, userDataPath), { recursive: true })
  writeProfileIndex(getOrcaProfileIndexPath(userDataPath), nextIndex)
  return {
    activeProfileId: nextIndex.activeProfileId,
    profiles: nextIndex.profiles,
    profile
  }
}

export function updateAgentCliLock(
  profileId: string,
  userDataPath: string,
  caps: OrcaCloudCapabilities
): OrcaProfileListState {
  const index = loadOrCreateProfileIndex(userDataPath)
  const profile = index.profiles.find((p) => p.id === profileId)
  const cloud = profile?.cloud
  if (!cloud) {
    return index
  }
  const linked = withAgentCliLock(profileId, cloud, caps)
  if (linked.lastAgentCliLock?.mode === cloud.lastAgentCliLock?.mode) {
    return index
  }
  const profiles = index.profiles.map((p) => (p === profile ? { ...p, cloud: linked } : p))
  writeProfileIndex(getOrcaProfileIndexPath(userDataPath), { ...index, profiles })
  return { activeProfileId: index.activeProfileId, profiles }
}

export function linkOrcaProfileToCloud(
  profileId: string,
  cloud: OrcaProfileCloudSummary,
  userDataPath: string,
  caps?: OrcaCloudCapabilities
): OrcaProfileListState {
  const index = loadOrCreateProfileIndex(userDataPath)
  const currentProfile = index.profiles.find((profile) => profile.id === profileId)
  if (!currentProfile) {
    throw new Error('unknown_orca_profile')
  }
  reconcileCurrentArtifactCloudCleanup(profileId, userDataPath, currentProfile.cloud)
  const linked = withAgentCliLock(profileId, cloud, caps, currentProfile.cloud)
  const cleanupNeedsCommit = artifactCloudCleanupNeedsCommit(profileId, userDataPath, cloud)
  const now = Date.now()
  let found = false
  let cloudIdentityChanged = false
  const profiles = index.profiles.map((profile) => {
    if (profile.id !== profileId) {
      return profile
    }
    found = true
    cloudIdentityChanged = Boolean(
      profile.cloud &&
      (profile.cloud.userId !== cloud.userId ||
        profile.cloud.cloudProfileId !== cloud.cloudProfileId ||
        (profile.cloud.activeOrgId ?? '') !== (cloud.activeOrgId ?? ''))
    )
    return toCloudLinkedProfile(profile, linked, now)
  })
  if (!found) {
    throw new Error('unknown_orca_profile')
  }
  if (cloudIdentityChanged || cleanupNeedsCommit) {
    prepareArtifactCloudCleanup(profileId, userDataPath, cloud)
  }
  const nextIndex = {
    ...index,
    profiles
  }
  writeProfileIndex(getOrcaProfileIndexPath(userDataPath), nextIndex)
  if (cloudIdentityChanged || cleanupNeedsCommit) {
    commitArtifactCloudCleanup(profileId, userDataPath, cloud)
    completeArtifactCloudCleanupIfCommitted(profileId, userDataPath, cloud)
  }
  return {
    activeProfileId: nextIndex.activeProfileId,
    profiles: nextIndex.profiles
  }
}

export function unlinkOrcaProfileFromCloud(
  profileId: string,
  userDataPath: string
): OrcaProfileListState {
  const index = loadOrCreateProfileIndex(userDataPath)
  const currentProfile = index.profiles.find((profile) => profile.id === profileId)
  if (!currentProfile) {
    throw new Error('unknown_orca_profile')
  }
  reconcileCurrentArtifactCloudCleanup(profileId, userDataPath, currentProfile.cloud)
  const now = Date.now()
  let found = false
  const profiles = index.profiles.map((profile) => {
    if (profile.id !== profileId) {
      return profile
    }
    found = true
    return toLocalProfile(profile, now)
  })
  if (!found) {
    throw new Error('unknown_orca_profile')
  }
  prepareArtifactCloudCleanup(profileId, userDataPath, undefined)
  const nextIndex = {
    ...index,
    profiles
  }
  writeProfileIndex(getOrcaProfileIndexPath(userDataPath), nextIndex)
  commitArtifactCloudCleanup(profileId, userDataPath, undefined)
  completeArtifactCloudCleanupIfCommitted(profileId, userDataPath, undefined)
  return {
    activeProfileId: nextIndex.activeProfileId,
    profiles: nextIndex.profiles
  }
}
