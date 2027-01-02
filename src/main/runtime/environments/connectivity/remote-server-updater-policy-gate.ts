import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import { REMOTE_SERVER_UPDATE_PINNED_CAPABILITY } from '#shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  UpdaterCheckParams,
  UpdaterInstallParams
} from '#shared/rpc-contract/updater/updater-params'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import { isValidVersion } from '../../../updater/releases/updater-fallback'
import { isPerfPrereleaseTag } from '../../../updater/releases/updater-prerelease-feed'
import {
  isTeamUpdatesDisabled,
  managesUpdates
} from '../../../updater/releases/updater-release-policy'
import {
  effectiveTeamPolicyForServer,
  readDesktopRemoteServerPolicyContext,
  readTeamRemoteServerPolicyContext,
  resolveRemoteServerReleaseTarget,
  validatePinnedInstallPolicy,
  type RemoteServerPolicyContext,
  type RemoteServerPolicySettingsReader,
  type RemoteServerReleaseDeps
} from '../../../updater/releases/remote-server-release-policy'
import { isPinnedInstallAllowedByDelay } from '../../../updater/releases/updater-pinned-remote-target'
import {
  hasReachedRequestedTarget,
  validateRemoteServerReleaseTarget,
  type RemoteServerTargetValidation
} from '../../../updater/releases/remote-server-release-target'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { callRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import {
  blockedByPolicy,
  cancelled,
  carriesTargetTag,
  fail,
  requestedVersionUnavailable,
  snap,
  type RemoteServerUpdaterPolicyDecision
} from './remote-server-updater-policy-responses'

type RemoteServerUpdaterPolicyMethod = 'updater.check' | 'updater.download' | 'updater.install'

/** The server did not tell its version or support: a managing team refuses, others let it decide. */
function decideWithoutHostStatus(
  request: { method: RemoteServerUpdaterPolicyMethod; params: unknown; runtimeId: string | null },
  team: RemoteServerPolicyContext['teamPolicy'],
  requestsExactTarget: boolean
): RemoteServerUpdaterPolicyDecision {
  const { method, runtimeId } = request
  if (isTeamUpdatesDisabled(team) && !team?.minimumVersion) {
    return blockedByPolicy(method, runtimeId)
  }
  if (managesUpdates(team)) {
    return fail(
      method,
      'remote_update_policy_blocked',
      'Could not verify server update policy support.',
      runtimeId
    )
  }
  return requestsExactTarget
    ? requestedVersionUnavailable(method, runtimeId)
    : { kind: 'forward', params: request.params }
}

/** Sends the server to the release that was found, or answers the check in its place. */
function answerReleaseLookup(
  method: RemoteServerUpdaterPolicyMethod,
  hostStatus: RuntimeStatus,
  hostRuntimeId: string,
  resolved: RemoteServerTargetValidation
): RemoteServerUpdaterPolicyDecision {
  if (resolved.kind === 'refused') {
    return resolved.code === 'remote_update_policy_blocked'
      ? blockedByPolicy(method, hostRuntimeId)
      : requestedVersionUnavailable(method, hostRuntimeId)
  }
  if (resolved.kind === 'disabled') {
    return blockedByPolicy(method, hostRuntimeId)
  }
  if (resolved.kind === 'not-available') {
    return snap(method, hostStatus, {
      state: 'not-available',
      userInitiated: true,
      ...(resolved.delayedUpdate ? { delayedUpdate: resolved.delayedUpdate } : {})
    })
  }
  if (resolved.kind === 'not-ready' || resolved.kind === 'unavailable') {
    const code = resolved.kind === 'not-ready' ? 'releaseNotReady' : 'updateServerUnreachable'
    const coded =
      (resolved.kind === 'unavailable' && resolved.codedFailure) || updaterCodedMessage(code)
    return snap(method, hostStatus, { state: 'error', ...coded, userInitiated: true })
  }
  return {
    kind: 'forward',
    params: {
      targetTag: resolved.targetTag,
      ...(isPerfPrereleaseTag(resolved.targetTag) ? { includePerfPrerelease: true } : {})
    },
    validatedRuntimeId: hostRuntimeId
  }
}

/** Client-held policy gate shared by desktop IPC and phone-relayed updates. Holds zero state. */
export async function enforceRemoteServerUpdaterPolicy(options: {
  method: RemoteServerUpdaterPolicyMethod
  params: unknown
  runtimeId: string | null
  signal?: AbortSignal
  getPolicyContext: () => RemoteServerPolicyContext
  getHostStatus: () => Promise<RuntimeStatus | null>
  resolveTarget?: typeof resolveRemoteServerReleaseTarget
  deps?: RemoteServerReleaseDeps
}): Promise<RemoteServerUpdaterPolicyDecision> {
  const { method, runtimeId, signal } = options
  if (signal?.aborted) {
    return cancelled(method, runtimeId)
  }
  // An exact target is honored only where it can be validated; otherwise the host would pick its own.
  const requestsExactTarget = method === 'updater.check' && carriesTargetTag(options.params)
  const policyContext = options.getPolicyContext()
  const hostStatus = await options.getHostStatus()
  if (signal?.aborted) {
    return cancelled(method, runtimeId)
  }
  if (!hostStatus) {
    return decideWithoutHostStatus(
      { method, runtimeId, params: options.params },
      policyContext.teamPolicy,
      requestsExactTarget
    )
  }

  const currentVersion = hostStatus.appVersion?.trim() ?? ''
  const effectiveTeam = effectiveTeamPolicyForServer(policyContext, currentVersion)
  const teamManaged = managesUpdates(effectiveTeam)
  const supportsPinned =
    hostStatus.capabilities?.includes(REMOTE_SERVER_UPDATE_PINNED_CAPABILITY) === true
  const hostRuntimeId = hostStatus.runtimeId

  if (isTeamUpdatesDisabled(effectiveTeam, currentVersion)) {
    // A server already on the requested release needs no update, so it is current, not blocked.
    const checked =
      requestsExactTarget && supportsPinned
        ? getCompiledSchema(UpdaterCheckParams).safeParse(options.params)
        : null
    return checked?.success &&
      checked.data.targetTag &&
      hasReachedRequestedTarget(checked.data.targetTag, currentVersion)
      ? snap(method, hostStatus, { state: 'not-available', userInitiated: true })
      : blockedByPolicy(method, hostRuntimeId)
  }
  if (!supportsPinned) {
    return teamManaged
      ? fail(
          method,
          'remote_update_manual_required',
          'This server is too old to enforce your team’s update policy. Update Orca on the server manually.',
          hostRuntimeId
        )
      : requestsExactTarget
        ? requestedVersionUnavailable(method, hostRuntimeId)
        : { kind: 'forward', params: options.params, validatedRuntimeId: hostRuntimeId }
  }

  if (method === 'updater.download') {
    return { kind: 'forward', params: options.params, validatedRuntimeId: hostRuntimeId }
  }

  if (method === 'updater.install') {
    const parsed = getCompiledSchema(UpdaterInstallParams).safeParse(options.params ?? {})
    if (!parsed.success) {
      return fail(method, 'invalid_argument', 'Invalid updater.install parameters.', hostRuntimeId)
    }
    const { expectedVersion } = parsed.data
    const verdict = validatePinnedInstallPolicy(currentVersion, expectedVersion, policyContext)
    if (verdict !== 'allow') {
      return blockedByPolicy(method, hostRuntimeId)
    }
    if (
      teamManaged &&
      expectedVersion &&
      !(await isPinnedInstallAllowedByDelay({
        currentVersion,
        expectedVersion,
        hostPlatform: hostStatus.hostPlatform,
        installMode: hostStatus.remoteUpdateSupport?.installMode,
        distribution: hostStatus.remoteUpdateSupport?.distribution,
        team: effectiveTeam,
        memberChannel: policyContext.memberChannel,
        getUpdateDelayDays: policyContext.getUpdateDelayDays,
        fetchReleaseTags: options.deps?.fetchReleaseTags,
        now: options.deps?.now,
        signal
      }))
    ) {
      return blockedByPolicy(method, hostRuntimeId)
    }
    return { kind: 'forward', params: parsed.data, validatedRuntimeId: hostRuntimeId }
  }

  const parsed = getCompiledSchema(UpdaterCheckParams).safeParse(options.params ?? {})
  if (!parsed.success) {
    return fail(method, 'invalid_argument', 'Invalid updater.check parameters.', hostRuntimeId)
  }
  if (!isValidVersion(currentVersion)) {
    return fail(
      method,
      'remote_update_policy_blocked',
      'Could not determine the server version for update policy checks.',
      hostRuntimeId
    )
  }

  const target = {
    currentVersion,
    hostPlatform: hostStatus.hostPlatform,
    installMode: hostStatus.remoteUpdateSupport?.installMode,
    distribution: hostStatus.remoteUpdateSupport?.distribution
  }
  const checkOptions = {
    includePrerelease: parsed.data.includePrerelease,
    includePerfPrerelease: parsed.data.includePerfPrerelease,
    ignoreUpdateDelay: parsed.data.ignoreUpdateDelay
  }
  const deps = { ...options.deps, signal }
  const { targetTag } = parsed.data
  const resolved = targetTag
    ? await validateRemoteServerReleaseTarget(targetTag, target, checkOptions, policyContext, deps)
    : await (options.resolveTarget ?? resolveRemoteServerReleaseTarget)(
        target,
        checkOptions,
        policyContext,
        deps
      )
  if (signal?.aborted) {
    return cancelled(method, hostRuntimeId)
  }

  return answerReleaseLookup(method, hostStatus, hostRuntimeId, resolved)
}

export function gateDesktopUpdaterCall(
  userDataPath: string,
  environment: { id: string; runtimeId: string | null },
  args: {
    method: RemoteServerUpdaterPolicyMethod
    params?: unknown
    expectedEnvironmentPairingRevision?: number
    expectedEnvironmentRuntimeId?: string
    wake?: boolean
  },
  settingsReader: RemoteServerPolicySettingsReader | null | undefined
): Promise<RemoteServerUpdaterPolicyDecision> {
  return dispatchRemoteServerUpdaterPolicy({
    userDataPath,
    environmentId: environment.id,
    runtimeId: environment.runtimeId,
    expectedPairingRevision: args.expectedEnvironmentPairingRevision,
    expectedRuntimeId: args.expectedEnvironmentRuntimeId,
    method: args.method,
    params: args.params,
    settingsReader,
    wake: args.wake === true
  })
}

/** The status already held for this server; null unless verified on the pairing and runtime asked for. */
function readVerifiedHostStatus(expected: {
  environmentId: string
  expectedPairingRevision?: number
  expectedRuntimeId?: string
}): RuntimeStatus | null {
  const snapshot = getRuntimeEnvironmentStatusSnapshot(expected.environmentId)
  return snapshot &&
    !snapshot.retired &&
    snapshot.verification === 'verified' &&
    snapshot.transport === 'ready' &&
    (expected.expectedPairingRevision === undefined ||
      snapshot.pairingRevision === expected.expectedPairingRevision) &&
    (expected.expectedRuntimeId === undefined ||
      snapshot.status?.runtimeId === expected.expectedRuntimeId)
    ? snapshot.status
    : null
}

export async function dispatchRemoteServerUpdaterPolicy(options: {
  userDataPath: string
  environmentId: string
  runtimeId: string | null
  expectedPairingRevision?: number
  expectedRuntimeId?: string
  method: RemoteServerUpdaterPolicyMethod
  params: unknown
  settingsReader: RemoteServerPolicySettingsReader | null | undefined
  signal?: AbortSignal
  wake?: boolean
}): Promise<RemoteServerUpdaterPolicyDecision> {
  return enforceRemoteServerUpdaterPolicy({
    method: options.method,
    params: options.params,
    runtimeId: options.runtimeId,
    signal: options.signal,
    getPolicyContext: () =>
      options.method === 'updater.check'
        ? readDesktopRemoteServerPolicyContext(options.settingsReader)
        : readTeamRemoteServerPolicyContext(options.settingsReader),
    getHostStatus: async () => {
      if (options.method !== 'updater.install') {
        const cached = readVerifiedHostStatus(options)
        if (cached?.appVersion) {
          return cached
        }
      }
      const response = await callRuntimeEnvironment(
        options.userDataPath,
        options.environmentId,
        'status.get',
        undefined,
        10_000,
        options.expectedPairingRevision,
        undefined,
        {
          expectedEnvironmentRuntimeId: options.expectedRuntimeId,
          signal: options.signal,
          wake: options.wake === true
        }
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get returns a RuntimeStatus result when response.ok is true.
      return response.ok ? (response.result as RuntimeStatus) : null
    }
  })
}
