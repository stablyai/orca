// Target discovery, compatibility evaluation, and typed RPC endpoint helpers for bot migration.
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import type { useTranslate } from '@/i18n/use-translate'
import { botHostTarget } from '@/lib/bot-hosts'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { translateHostDisplayLabel } from '@/runtime/hosts/display/execution-host-label'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { BOTS_MOVE_RUNTIME_CAPABILITY } from '../../../../../../shared/bot-runtime-capabilities'
import type { BotMigrationHostSummary } from '../../../../../../shared/bots/bot-migration'
import type { BotMoveRpcEndpoint } from '../../../../../../shared/bots/bot-migration-coordinator'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../../../shared/execution-host/execution-host-registry'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type {
  BotMoveHostJournalView,
  BotMovePreflightResult,
  BotMoveStageResult,
  BotMoveWorkspaceResolutionInput
} from '../../../../../../shared/rpc-contract/bots-move-params'

export const DETACH_WORKSPACE_VALUE = '__detach__'

export type MoveTranslateFn = ReturnType<typeof useTranslate>

export type RawTargetHost = {
  hostId: ExecutionHostId
  label: string
  platform: NodeJS.Platform | null
  environmentId?: string
  offline: boolean
  missingCapability: boolean
}

export type CandidateTargetHost = {
  hostId: ExecutionHostId
  label: string
  platform: NodeJS.Platform | null
  environmentId?: string
  blockedReason: string | null
  hostSummary: BotMigrationHostSummary | null
}

export type MoveStateAnswer = {
  host: BotMigrationHostSummary
  entries: BotMoveHostJournalView[]
}

export type DestHostStateEntry = {
  hostId: ExecutionHostId
  state: MoveStateAnswer
}

export function makeMoveEndpoint(hostId: ExecutionHostId): BotMoveRpcEndpoint {
  const target = botHostTarget(hostId)
  return {
    preflight: (p) => callRuntimeRpc(target, 'bots.move.preflight', p),
    prepare: (p) => callRuntimeRpc(target, 'bots.move.prepare', p),
    snapshot: (p) => callRuntimeRpc(target, 'bots.move.snapshot', p),
    readChunk: (p) => callRuntimeRpc(target, 'bots.move.readChunk', p),
    stage: (p) => callRuntimeRpc(target, 'bots.move.stage', p),
    stageChunk: (p) => callRuntimeRpc(target, 'bots.move.stageChunk', p),
    verify: (p) => callRuntimeRpc(target, 'bots.move.verify', p),
    confirm: (p) => callRuntimeRpc(target, 'bots.move.confirm', p),
    finalize: (p) => callRuntimeRpc(target, 'bots.move.finalize', p),
    activate: (p) => callRuntimeRpc(target, 'bots.move.activate', p),
    abort: (p) => callRuntimeRpc(target, 'bots.move.abort', p),
    state: (p) => callRuntimeRpc(target, 'bots.move.state', p),
    reclaimToken: (p) => callRuntimeRpc(target, 'bots.move.reclaimToken', p)
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function computeRawMoveTargets(args: {
  sourceHostId: ExecutionHostId
  sshTargetLabels?: ReadonlyMap<string, string>
  runtimeEnvironments?: readonly PublicKnownRuntimeEnvironment[]
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeEnvironmentStatus>
  hostLabelOverrides?: GlobalSettings['hostSettingOverrides']
  t: MoveTranslateFn
}): RawTargetHost[] {
  const registry = buildExecutionHostRegistry({
    repos: [],
    settings: null,
    hostSource: 'configured-only',
    sshTargetLabels: args.sshTargetLabels,
    runtimeEnvironments: args.runtimeEnvironments,
    hostLabelOverrides: getHostDisplayLabelOverrides(
      args.hostLabelOverrides ? { hostSettingOverrides: args.hostLabelOverrides } : null
    )
  })
  const labels = new Map(registry.map((host) => [host.id, host.label]))
  const list: RawTargetHost[] = []
  const sourceHostKey: string = args.sourceHostId

  if (sourceHostKey !== LOCAL_EXECUTION_HOST_ID) {
    list.push({
      hostId: LOCAL_EXECUTION_HOST_ID,
      label: translateHostDisplayLabel(registry[0], args.t),
      platform: getRendererAppPlatform(),
      offline: false,
      missingCapability: false
    })
  }

  for (const env of args.runtimeEnvironments ?? []) {
    const hostId: ExecutionHostId = toRuntimeExecutionHostId(env.id)
    const hostIdKey: string = hostId
    if (hostIdKey === sourceHostKey) {
      continue
    }
    const entry = args.runtimeStatusByEnvironmentId?.get(env.id)
    const connection = runtimeHostConnectionStateForEntry(entry)
    const status =
      connection === 'connected' || connection === 'workspace-window-closed'
        ? lastVerifiedRuntimeStatus(entry)
        : null
    list.push({
      hostId,
      label: labels.get(hostId) ?? env.name,
      platform: status?.hostPlatform ?? null,
      environmentId: env.id,
      offline: !status,
      missingCapability: Boolean(
        status && !status.capabilities?.includes(BOTS_MOVE_RUNTIME_CAPABILITY)
      )
    })
  }
  return list
}

export function evaluateCandidateTargets(args: {
  rawTargets: readonly RawTargetHost[]
  destHostStates: readonly DestHostStateEntry[]
  loadingHosts: boolean
  sourcePreflight: BotMovePreflightResult | null
  t: MoveTranslateFn
}): CandidateTargetHost[] {
  const { rawTargets, destHostStates, loadingHosts, sourcePreflight, t } = args
  const sourceAccountId = sourcePreflight?.host.accountUserId ?? null
  const sourceInstallId = sourcePreflight?.host.installationId ?? null
  const byHostId = new Map(destHostStates.map((entry) => [entry.hostId, entry.state]))

  return rawTargets.map((item) => {
    const base = {
      hostId: item.hostId,
      label: item.label,
      platform: item.platform,
      environmentId: item.environmentId
    }
    if (item.offline) {
      return {
        ...base,
        blockedReason: t('bots.move.hostOffline', 'Can’t reach {{host}}', { host: item.label }),
        hostSummary: null
      }
    }
    if (item.missingCapability) {
      return {
        ...base,
        blockedReason: t('bots.move.hostUpdateNeeded', 'Update Orca on {{host}} to move bots', {
          host: item.label
        }),
        hostSummary: null
      }
    }
    const hostSummary = byHostId.get(item.hostId)?.host ?? null
    if (loadingHosts && !hostSummary) {
      return {
        ...base,
        blockedReason: t('bots.move.checkingHost', 'Checking {{host}}…', { host: item.label }),
        hostSummary: null
      }
    }
    if (!hostSummary) {
      return {
        ...base,
        blockedReason: t('bots.move.hostUnavailable', '{{host}} is not ready for bot moves yet', {
          host: item.label
        }),
        hostSummary: null
      }
    }
    if (sourceInstallId && hostSummary.installationId === sourceInstallId) {
      return {
        ...base,
        blockedReason: t('bots.move.sameComputer', 'Same Orca installation as current host'),
        hostSummary
      }
    }
    if (!sourceAccountId || !hostSummary.accountUserId) {
      return {
        ...base,
        blockedReason: t(
          'bots.move.signInRequired',
          'Sign in with your Orca account on both computers'
        ),
        hostSummary
      }
    }
    if (sourceAccountId !== hostSummary.accountUserId) {
      return {
        ...base,
        blockedReason: t(
          'bots.move.accountMismatch',
          '{{host}} is signed in to a different Orca account',
          { host: item.label }
        ),
        hostSummary
      }
    }
    return { ...base, blockedReason: null, hostSummary }
  })
}

export function buildWorkspaceResolutions(
  choices: Record<string, string>,
  stageRes: BotMoveStageResult | null
): BotMoveWorkspaceResolutionInput[] {
  if (!stageRes) {
    return []
  }
  return stageRes.workspaceCandidates.map((cand) => {
    const picked = choices[cand.sourceWorkspaceId]
    if (picked && picked !== DETACH_WORKSPACE_VALUE) {
      return {
        sourceWorkspaceId: cand.sourceWorkspaceId,
        action: 'attach',
        targetWorkspaceId: picked
      }
    }
    return {
      sourceWorkspaceId: cand.sourceWorkspaceId,
      action: 'detach'
    }
  })
}
