import type { RemoteServerUpdateInstallMode } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { normalizeTagToVersion, type ReleaseChannel } from '../../../shared/updater/release-channel'
import { normalizeUpdateDelayDays } from '../../../shared/updater/update-delay'
import type { DelayedUpdate } from '../../../shared/updater/update-status-types'
import { isPrereleaseVersion, isValidVersion } from './updater-fallback'
import {
  isPerfPrereleaseTag,
  type FetchNewerReleaseTagOptions,
  type FetchNewerReleaseTagsResult
} from './updater-prerelease-feed'
import type { DatedReleaseTag } from './updater-release-delay'
import {
  applyEmergencyUpdateFloor,
  managesUpdates,
  releaseSelectionPolicy,
  sameTeamUpdatePolicy,
  teamAllowsUpdate,
  type TeamUpdatePolicy
} from './updater-release-policy'
import type { PlatformManifestStatus } from './updater-release-readiness'

export type RemoteServerReleaseTarget = {
  /** Evaluated against the paired server's running version, never desktop's version. */
  currentVersion: string
  hostPlatform?: NodeJS.Platform
  installMode?: RemoteServerUpdateInstallMode
}

export type RemoteServerUpdatePolicyContext = {
  teamPolicy: TeamUpdatePolicy | undefined
  emergencyFloor: string | null
  memberChannel: ReleaseChannel | null
  getUpdateDelayDays: (() => number) | null
}

export type EffectiveRemoteServerPolicy = {
  team: TeamUpdatePolicy | undefined
  isPerfCheck: boolean
  includePrerelease: boolean
  delayDays: number
  minimumVersion?: string
  ignoreDelay: boolean
  memberDelayDays: number
  memberChannel: ReleaseChannel | null
}

export type RemoteServerUpdateApproval = {
  serverCurrentVersion: string
  policy: EffectiveRemoteServerPolicy
  tags: readonly string[]
}

export type RemoteServerReleaseResolution =
  | {
      kind: 'target'
      targetTag: string
      targetVersion: string
      approvedTags: readonly string[]
      policy: EffectiveRemoteServerPolicy
      delayedUpdate: DelayedUpdate | null
    }
  | {
      kind: 'not-available'
      delayedUpdate: DelayedUpdate | null
      policy: EffectiveRemoteServerPolicy
    }
  | { kind: 'refused'; code: 'teamUpdatePolicy'; message: string }
  | {
      kind: 'unavailable'
      reason: 'invalid-version' | 'feed-unavailable'
      message: string
      policyEnforced: boolean
    }

export type RemoteServerInstallCheckResult =
  | { allowed: true }
  | { allowed: false; reason: 'invalid-version' | 'policy-changed' | 'unapproved-version' }

export type RemoteServerReleasePolicyDeps = {
  now?: number
  isRetired?: () => boolean
  fetchReleaseTags?: (
    currentVersion: string,
    maxTags: number,
    options: FetchNewerReleaseTagOptions
  ) => Promise<FetchNewerReleaseTagsResult>
  probeTagReadiness?: (
    tag: string,
    target: RemoteServerReleaseTarget
  ) => Promise<PlatformManifestStatus>
  fetchLatestStableTag?: (target: RemoteServerReleaseTarget) => Promise<string | null>
  fetchFeedTags?: () => Promise<DatedReleaseTag[] | null>
  fetchOlderTags?: (
    settlesDelay: (tags: DatedReleaseTag[]) => boolean,
    now: number
  ) => Promise<DatedReleaseTag[] | null>
}

export type RemoteServerUpdateApprovalStore = {
  begin: (environmentId: string) => symbol
  commit: (environmentId: string, token: symbol, approval: RemoteServerUpdateApproval) => boolean
  finish: (environmentId: string, token: symbol) => void
  get: (environmentId: string) => RemoteServerUpdateApproval | null
  set: (environmentId: string, approval: RemoteServerUpdateApproval) => void
  clearApproval: (environmentId: string) => void
  delete: (environmentId: string) => void
  prune: (knownIds: ReadonlySet<string>) => void
  size: () => number
  clear: () => void
}

export function createRemoteServerUpdateApprovalStore(): RemoteServerUpdateApprovalStore {
  const approvals = new Map<string, RemoteServerUpdateApproval>()
  const inFlight = new Map<string, Set<symbol>>()

  const releaseToken = (environmentId: string, token: symbol): void => {
    const tokens = inFlight.get(environmentId)
    if (!tokens) {
      return
    }
    tokens.delete(token)
    if (tokens.size === 0) {
      inFlight.delete(environmentId)
    }
  }

  return {
    begin: (environmentId) => {
      const token = Symbol(environmentId)
      let tokens = inFlight.get(environmentId)
      if (!tokens) {
        tokens = new Set()
        inFlight.set(environmentId, tokens)
      }
      tokens.add(token)
      return token
    },
    commit: (environmentId, token, approval) => {
      const tokens = inFlight.get(environmentId)
      if (!tokens?.has(token)) {
        return false
      }
      releaseToken(environmentId, token)
      approvals.set(environmentId, approval)
      return true
    },
    finish: releaseToken,
    get: (environmentId) => approvals.get(environmentId) ?? null,
    set: (environmentId, approval) => {
      approvals.set(environmentId, approval)
    },
    clearApproval: (environmentId) => {
      approvals.delete(environmentId)
    },
    delete: (environmentId) => {
      approvals.delete(environmentId)
      inFlight.delete(environmentId)
    },
    prune: (knownIds) => {
      for (const environmentId of approvals.keys()) {
        if (!knownIds.has(environmentId)) {
          approvals.delete(environmentId)
        }
      }
      for (const environmentId of inFlight.keys()) {
        if (!knownIds.has(environmentId)) {
          inFlight.delete(environmentId)
        }
      }
    },
    size: () => approvals.size,
    clear: () => {
      approvals.clear()
      inFlight.clear()
    }
  }
}

export const desktopRemoteServerUpdateApprovals = createRemoteServerUpdateApprovalStore()

export function clearRemoteServerUpdateApproval(environmentId: string): void {
  desktopRemoteServerUpdateApprovals.delete(environmentId)
}

export function pruneRemoteServerUpdateApprovals(knownIds: ReadonlySet<string>): void {
  desktopRemoteServerUpdateApprovals.prune(knownIds)
}

export function readMemberDelayDays(getUpdateDelayDays: (() => number) | null): number {
  if (!getUpdateDelayDays) {
    return 0
  }
  try {
    return normalizeUpdateDelayDays(getUpdateDelayDays())
  } catch {
    return 0
  }
}

export function canInstallRemoteServerUpdate(
  serverCurrentVersion: string,
  downloadedVersion: string,
  policyContext: RemoteServerUpdatePolicyContext,
  approval: RemoteServerUpdateApproval | null
): RemoteServerInstallCheckResult {
  const normalizedDownloaded = normalizeTagToVersion(downloadedVersion.trim())
  if (!isValidVersion(normalizedDownloaded) || !isValidVersion(serverCurrentVersion)) {
    return { allowed: false, reason: 'invalid-version' }
  }

  const currentTeam = applyEmergencyUpdateFloor(
    policyContext.teamPolicy,
    policyContext.emergencyFloor,
    serverCurrentVersion
  )
  const currentMemberDelayDays = readMemberDelayDays(policyContext.getUpdateDelayDays)
  const matchingApproval =
    approval !== null && approval.serverCurrentVersion === serverCurrentVersion ? approval : null

  if (managesUpdates(currentTeam)) {
    if (!matchingApproval) {
      return { allowed: false, reason: 'unapproved-version' }
    }
    const allowedByTeam = teamAllowsUpdate(
      currentTeam,
      { policy: matchingApproval.policy.team, tags: matchingApproval.tags },
      normalizedDownloaded,
      !matchingApproval.policy.isPerfCheck
    )
    if (!allowedByTeam) {
      return {
        allowed: false,
        reason: sameTeamUpdatePolicy(matchingApproval.policy.team, currentTeam)
          ? 'unapproved-version'
          : 'policy-changed'
      }
    }
    const currentSelection = releaseSelectionPolicy({
      team: currentTeam,
      variant: currentTeam?.updateChannel === 'rc' ? 'prerelease' : 'default',
      version: serverCurrentVersion,
      includePrerelease: matchingApproval.policy.includePrerelease,
      memberChannel: policyContext.memberChannel,
      ignoreDelay: matchingApproval.policy.ignoreDelay,
      getUpdateDelayDays: () => currentMemberDelayDays
    })
    const delayRaisedUnderIgnore =
      matchingApproval.policy.ignoreDelay &&
      currentMemberDelayDays > matchingApproval.policy.memberDelayDays
    return currentSelection.delayDays > matchingApproval.policy.delayDays || delayRaisedUnderIgnore
      ? { allowed: false, reason: 'policy-changed' }
      : { allowed: true }
  }

  if (currentMemberDelayDays > 0) {
    if (
      !matchingApproval ||
      !matchingApproval.tags.some((tag) => normalizeTagToVersion(tag) === normalizedDownloaded)
    ) {
      return { allowed: false, reason: 'unapproved-version' }
    }
    const delaySatisfied =
      matchingApproval.policy.delayDays >= currentMemberDelayDays ||
      ((matchingApproval.policy.ignoreDelay || matchingApproval.policy.isPerfCheck) &&
        currentMemberDelayDays <= matchingApproval.policy.memberDelayDays)
    if (!delaySatisfied) {
      return { allowed: false, reason: 'policy-changed' }
    }
  }

  if (matchingApproval) {
    if (!matchingApproval.policy.includePrerelease && isPrereleaseVersion(normalizedDownloaded)) {
      return { allowed: false, reason: 'unapproved-version' }
    }
    if (!matchingApproval.policy.isPerfCheck && isPerfPrereleaseTag(normalizedDownloaded)) {
      return { allowed: false, reason: 'unapproved-version' }
    }
  }

  if (
    policyContext.memberChannel === 'stable' &&
    isPrereleaseVersion(normalizedDownloaded) &&
    (!matchingApproval || matchingApproval.policy.memberChannel !== 'stable')
  ) {
    return { allowed: false, reason: 'policy-changed' }
  }

  return { allowed: true }
}
