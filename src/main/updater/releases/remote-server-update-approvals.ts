import type { RemoteServerUpdateInstallMode } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { ReleaseChannel } from '../../../shared/updater/release-channel'
import type { DelayedUpdate } from '../../../shared/updater/update-status-types'
import type {
  FetchNewerReleaseTagOptions,
  FetchNewerReleaseTagsResult
} from './updater-prerelease-feed'
import type { DatedReleaseTag } from './updater-release-delay'
import type { TeamUpdatePolicy } from './updater-release-policy'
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
