import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import {
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY,
  type RemoteServerUpdaterSnapshot
} from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  UpdaterCheckParams,
  UpdaterInstallParams
} from '../../../../shared/rpc-contract/updater/updater-params'
import {
  updaterCodedMessage,
  updaterFailureText
} from '../../../../shared/updater/updater-failure-copy'
import type { UpdateStatus } from '../../../../shared/updater/update-status-types'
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
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { callRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'

export type RemoteServerUpdaterPolicyMethod =
  | 'updater.check'
  | 'updater.download'
  | 'updater.install'

export type RemoteServerUpdaterPolicyDecision =
  | { kind: 'forward'; params: unknown; validatedRuntimeId?: string }
  | { kind: 'respond'; response: RuntimeRpcResponse<unknown> }

const fail = (
  method: string,
  code: string,
  message: string,
  runtimeId: string | null
): RemoteServerUpdaterPolicyDecision => ({
  kind: 'respond',
  response: { id: method, ok: false, error: { code, message }, _meta: { runtimeId } }
})

const blockedByPolicy = (method: string, runtimeId: string | null) =>
  fail(method, 'remote_update_policy_blocked', updaterFailureText('teamUpdatePolicy'), runtimeId)

const cancelled = (method: string, runtimeId: string | null) =>
  fail(method, 'remote_runtime_unavailable', 'The update request was cancelled.', runtimeId)

const snap = (
  method: string,
  status: RuntimeStatus,
  updaterStatus: UpdateStatus
): RemoteServerUpdaterPolicyDecision => ({
  kind: 'respond',
  response: {
    id: method,
    ok: true,
    result: {
      appVersion: status.appVersion?.trim() ?? '',
      runtimeId: status.runtimeId,
      support: status.remoteUpdateSupport ?? {
        installMode: 'interactive',
        automatic: true,
        reason: 'available'
      },
      status: updaterStatus
    } satisfies RemoteServerUpdaterSnapshot,
    _meta: { runtimeId: status.runtimeId }
  }
})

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
  const policyContext = options.getPolicyContext()
  const hostStatus = await options.getHostStatus()
  if (signal?.aborted) {
    return cancelled(method, runtimeId)
  }
  if (!hostStatus) {
    const team = policyContext.teamPolicy
    if (isTeamUpdatesDisabled(team) && !team?.minimumVersion) {
      return blockedByPolicy(method, runtimeId)
    }
    return managesUpdates(team)
      ? fail(
          method,
          'remote_update_policy_blocked',
          'Could not verify server update policy support.',
          runtimeId
        )
      : { kind: 'forward', params: options.params }
  }

  const currentVersion = hostStatus.appVersion?.trim() ?? ''
  const effectiveTeam = effectiveTeamPolicyForServer(policyContext, currentVersion)
  const teamManaged = managesUpdates(effectiveTeam)
  const supportsPinned =
    hostStatus.capabilities?.includes(REMOTE_SERVER_UPDATE_PINNED_CAPABILITY) === true
  const hostRuntimeId = hostStatus.runtimeId

  if (isTeamUpdatesDisabled(effectiveTeam, currentVersion)) {
    return blockedByPolicy(method, hostRuntimeId)
  }
  if (!supportsPinned) {
    return teamManaged
      ? fail(
          method,
          'remote_update_manual_required',
          'This server is too old to enforce your team’s update policy. Update Orca on the server manually.',
          hostRuntimeId
        )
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

  const resolveTarget = options.resolveTarget ?? resolveRemoteServerReleaseTarget
  const { installMode, distribution } = hostStatus.remoteUpdateSupport ?? {}
  const resolved = await resolveTarget(
    { currentVersion, hostPlatform: hostStatus.hostPlatform, installMode, distribution },
    {
      includePrerelease: parsed.data.includePrerelease,
      includePerfPrerelease: parsed.data.includePerfPrerelease,
      ignoreUpdateDelay: parsed.data.ignoreUpdateDelay
    },
    policyContext,
    { ...options.deps, signal }
  )
  if (signal?.aborted) {
    return cancelled(method, hostRuntimeId)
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
    return snap(method, hostStatus, {
      state: 'error',
      ...updaterCodedMessage(code),
      userInitiated: true
    })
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
        const snapshot = getRuntimeEnvironmentStatusSnapshot(options.environmentId)
        const cached =
          snapshot &&
          !snapshot.retired &&
          snapshot.verification === 'verified' &&
          snapshot.transport === 'ready' &&
          (options.expectedPairingRevision === undefined ||
            snapshot.pairingRevision === options.expectedPairingRevision) &&
          (options.expectedRuntimeId === undefined ||
            snapshot.status?.runtimeId === options.expectedRuntimeId)
            ? snapshot.status
            : null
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
