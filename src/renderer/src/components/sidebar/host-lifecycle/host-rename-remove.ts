import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeStatusByEnvironmentId } from '../../../../../shared/execution-host/execution-host-registry-entry'
import {
  clearHostSettingOverride,
  getHostSettingOverride,
  setHostSettingOverride,
  type HostSettingOverrides
} from '../../../../../shared/execution-host/host-setting-overrides'
import { getManagedOrcadSshTargetId } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { relayedWslDirectCopies } from '../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import {
  relayedWslHostOf,
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  runtimeEnvironmentById,
  runtimeEnvironmentByManagedSshTargetId
} from '@/runtime/hosts/runtime-environment-catalog-index'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreKey } from '@/store/use-app-store-keys'

type OverridesSlice = Pick<GlobalSettings, 'hostSettingOverrides'>
type OverridesMap = Partial<Record<ExecutionHostId, HostSettingOverrides>>

export type HostDisplayLabelIdentity = {
  canonicalHostId: ExecutionHostId
  aliasHostIds: readonly ExecutionHostId[]
  present: boolean
}

export type HostDisplayLabelIdentityState = {
  runtimeEnvironments?: readonly PublicKnownRuntimeEnvironment[]
  sshTargetLabels?: ReadonlyMap<string, string>
  runtimeStatusByEnvironmentId?: RuntimeStatusByEnvironmentId
}

/** Undefined means the host uses its derived label. */
export function getHostDisplayLabelOverride(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId
): string | undefined {
  return getHostSettingOverride(settings, hostId, 'displayLabel')
}

/** A blank rename clears the override and restores the derived label. */
export function applyHostRename(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId,
  nextLabel: string
): OverridesMap {
  return setHostSettingOverride(settings, hostId, 'displayLabel', nextLabel)
}

export function clearHostRename(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId
): OverridesMap {
  return clearHostSettingOverride(settings, hostId, 'displayLabel')
}

// Managed twins key on ssh:<targetId>; folded relayed WSL copies key on their direct pairing (or its SSH twin).
export function resolveHostDisplayLabelIdentity(
  hostId: ExecutionHostId,
  state: HostDisplayLabelIdentityState,
  fallback?: PublicKnownRuntimeEnvironment
): HostDisplayLabelIdentity {
  const parsed = parseExecutionHostId(hostId)
  const views = relayedWslHostsSnapshot()
  const baseEnvs = state.runtimeEnvironments ?? []
  const copies =
    parsed && parsed.kind !== 'local' && views.size && state.runtimeStatusByEnvironmentId?.size
      ? relayedWslDirectCopies(
          [...views.values()],
          fallback && !runtimeEnvironmentById(baseEnvs, fallback.id)
            ? [...baseEnvs, fallback]
            : baseEnvs,
          state.runtimeStatusByEnvironmentId
        )
      : null
  const relayedOf = (directId: string): ExecutionHostId[] =>
    [...(copies ?? [])]
      .filter(([, direct]) => direct === directId)
      .map(([id]) => toRuntimeExecutionHostId(id))
  if (parsed?.kind === 'runtime') {
    const foldedDirectId = copies?.get(parsed.environmentId)
    const directEnvId = foldedDirectId ?? parsed.environmentId
    const directHostId = foldedDirectId ? toRuntimeExecutionHostId(foldedDirectId) : hostId
    const storeEnv = runtimeEnvironmentById(state.runtimeEnvironments, directEnvId)
    const env = storeEnv ?? (fallback?.id === directEnvId ? fallback : undefined)
    const targetId = env ? getManagedOrcadSshTargetId(env) : null
    const hasTwin = Boolean(targetId && state.sshTargetLabels?.has(targetId))
    return {
      canonicalHostId: hasTwin && targetId ? toSshExecutionHostId(targetId) : directHostId,
      aliasHostIds: [
        ...(hasTwin ? [directHostId] : []),
        ...(foldedDirectId ? [hostId] : relayedOf(directEnvId))
      ],
      present: storeEnv !== undefined || (!foldedDirectId && relayedWslHostOf(hostId) !== null)
    }
  }
  if (parsed?.kind === 'ssh') {
    const present = Boolean(state.sshTargetLabels?.has(parsed.targetId))
    const env = present
      ? runtimeEnvironmentByManagedSshTargetId(state.runtimeEnvironments, parsed.targetId)
      : undefined
    return {
      canonicalHostId: hostId,
      aliasHostIds: env ? [toRuntimeExecutionHostId(env.id), ...relayedOf(env.id)] : [],
      present
    }
  }
  return { canonicalHostId: hostId, aliasHostIds: [], present: true }
}

const subscribeNone = (): (() => void) => () => {}
const readNone = (): undefined => undefined

export function useHostDisplayLabelIdentity(
  hostId: ExecutionHostId,
  fallback?: PublicKnownRuntimeEnvironment
): HostDisplayLabelIdentity {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const hasRelayed =
    useSyncExternalStore(subscribeRelayedWslHosts, relayedWslHostsSnapshot, relayedWslHostsSnapshot)
      .size > 0
  const runtimeStatusByEnvironmentId = useSyncExternalStore(
    hasRelayed ? appRuntimeStatusSubscriptions().subscribeStatuses : subscribeNone,
    hasRelayed ? readRuntimeStatuses : readNone,
    readNone
  )
  return resolveHostDisplayLabelIdentity(
    hostId,
    { runtimeEnvironments, sshTargetLabels, runtimeStatusByEnvironmentId },
    fallback
  )
}

export const hasHostDisplayLabelIdentityChanged = (
  opened: HostDisplayLabelIdentity,
  current: HostDisplayLabelIdentity
): boolean =>
  current.canonicalHostId !== opened.canonicalHostId ||
  current.aliasHostIds.length !== opened.aliasHostIds.length ||
  current.aliasHostIds.some((id, i) => id !== opened.aliasHostIds[i]) ||
  (opened.present && !current.present)

export const resolveHostDisplayLabelOverride = (
  settings: OverridesSlice | null | undefined,
  identity: Pick<HostDisplayLabelIdentity, 'canonicalHostId' | 'aliasHostIds'>
): string | undefined =>
  getHostDisplayLabelOverride(settings, identity.canonicalHostId) ??
  identity.aliasHostIds.map((id) => getHostDisplayLabelOverride(settings, id)).find(Boolean)

const clearHostRenames = (overrides: OverridesMap, ids: readonly ExecutionHostId[]): OverridesMap =>
  ids.reduce((hostSettingOverrides, id) => clearHostRename({ hostSettingOverrides }, id), overrides)

export function applyResolvedHostRename(
  settings: OverridesSlice | null | undefined,
  identity: Pick<HostDisplayLabelIdentity, 'canonicalHostId' | 'aliasHostIds'>,
  nextLabel: string
): { nextOverrides: OverridesMap; changed: boolean } {
  const existing = getHostDisplayLabelOverride(settings, identity.canonicalHostId) ?? ''
  const hasAlias = identity.aliasHostIds.some(
    (id) => getHostDisplayLabelOverride(settings, id) !== undefined
  )
  if (existing === nextLabel.trim() && !hasAlias) {
    return { nextOverrides: settings?.hostSettingOverrides ?? {}, changed: false }
  }
  return {
    nextOverrides: clearHostRenames(
      applyHostRename(settings, identity.canonicalHostId, nextLabel),
      identity.aliasHostIds
    ),
    changed: true
  }
}

/** Drop departed host displayLabel overrides (preserving surviving SSH twins); awaits a throwing write and surfaces failure when `notice` is passed. */
export async function clearRemovedHostDisplayLabel(
  state: {
    settings: OverridesSlice | null | undefined
    updateSettingsOrThrow: (updates: Pick<GlobalSettings, 'hostSettingOverrides'>) => Promise<void>
  } & HostDisplayLabelIdentityState,
  hostId: ExecutionHostId,
  notice?: { displayName?: string; t?: Translate; identity?: HostDisplayLabelIdentity }
): Promise<boolean> {
  const identity = notice?.identity ?? resolveHostDisplayLabelIdentity(hostId, state)
  const ids = [identity.canonicalHostId, ...identity.aliasHostIds].filter(
    (id) => id === hostId || !id.startsWith('ssh:')
  )
  if (!ids.some((id) => getHostDisplayLabelOverride(state.settings, id) !== undefined)) {
    return false
  }
  try {
    await state.updateSettingsOrThrow({
      hostSettingOverrides: clearHostRenames(state.settings?.hostSettingOverrides ?? {}, ids)
    })
    return true
  } catch (err) {
    if (!notice) {
      throw err
    }
    const detail = readIpcErrorDetail(err)
    const message = (notice.t ?? translate)(
      'auto.components.settings.RuntimeEnvironmentsPane.clearDisplayLabelFailed',
      'Removed {{value0}}, but could not clear its saved display name.',
      { value0: notice.displayName ?? 'server' }
    )
    toast.error(detail ? `${message} (${detail})` : message)
    return false
  }
}

export type HostRemovalTarget =
  | { kind: 'ssh'; targetId: string }
  | { kind: 'runtime'; environmentId: string }
  | null

/** Runtime removal needs server-pane context; SSH targets can be removed inline. */
export function resolveHostRemoval(hostId: ExecutionHostId): HostRemovalTarget {
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'ssh') {
    return { kind: 'ssh', targetId: parsed.targetId }
  }
  if (parsed?.kind === 'runtime') {
    return { kind: 'runtime', environmentId: parsed.environmentId }
  }
  return null
}
