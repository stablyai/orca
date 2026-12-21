import { toast } from 'sonner'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  clearHostSettingOverride,
  getHostSettingOverride,
  setHostSettingOverride,
  type HostSettingOverrides
} from '../../../../../shared/execution-host/host-setting-overrides'
import { getManagedOrcadSshTargetId } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  runtimeEnvironmentById,
  runtimeEnvironmentByManagedSshTargetId
} from '@/runtime/hosts/runtime-environment-catalog-index'

type OverridesSlice = Pick<GlobalSettings, 'hostSettingOverrides'>
type OverridesMap = Partial<Record<ExecutionHostId, HostSettingOverrides>>

export type HostDisplayLabelIdentity = {
  canonicalHostId: ExecutionHostId
  legacyRuntimeHostId?: ExecutionHostId
  present: boolean
}

export type HostDisplayLabelIdentityState = {
  runtimeEnvironments?: readonly PublicKnownRuntimeEnvironment[]
  sshTargetLabels?: ReadonlyMap<string, string>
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

// Managed twins key on ssh:<targetId> and fall back to runtime:<envId>; orphans keep runtime:<envId>.
export function resolveHostDisplayLabelIdentity(
  hostId: ExecutionHostId,
  state: HostDisplayLabelIdentityState,
  fallback?: PublicKnownRuntimeEnvironment
): HostDisplayLabelIdentity {
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime') {
    const storeEnv = runtimeEnvironmentById(state.runtimeEnvironments, parsed.environmentId)
    const env = storeEnv ?? (fallback?.id === parsed.environmentId ? fallback : undefined)
    const targetId = env ? getManagedOrcadSshTargetId(env) : null
    const hasTwin = Boolean(targetId && state.sshTargetLabels?.has(targetId))
    return {
      canonicalHostId: hasTwin && targetId ? toSshExecutionHostId(targetId) : hostId,
      ...(hasTwin ? { legacyRuntimeHostId: hostId } : {}),
      present: storeEnv !== undefined
    }
  }
  if (parsed?.kind === 'ssh') {
    const present = Boolean(state.sshTargetLabels?.has(parsed.targetId))
    const env = present
      ? runtimeEnvironmentByManagedSshTargetId(state.runtimeEnvironments, parsed.targetId)
      : undefined
    return {
      canonicalHostId: hostId,
      ...(env ? { legacyRuntimeHostId: toRuntimeExecutionHostId(env.id) } : {}),
      present
    }
  }
  return { canonicalHostId: hostId, present: true }
}

export const hasHostDisplayLabelIdentityChanged = (
  opened: HostDisplayLabelIdentity,
  current: HostDisplayLabelIdentity
): boolean =>
  current.canonicalHostId !== opened.canonicalHostId ||
  current.legacyRuntimeHostId !== opened.legacyRuntimeHostId ||
  (opened.present && !current.present)

export const resolveHostDisplayLabelOverride = (
  settings: OverridesSlice | null | undefined,
  identity: Pick<HostDisplayLabelIdentity, 'canonicalHostId' | 'legacyRuntimeHostId'>
): string | undefined =>
  getHostDisplayLabelOverride(settings, identity.canonicalHostId) ??
  (identity.legacyRuntimeHostId
    ? getHostDisplayLabelOverride(settings, identity.legacyRuntimeHostId)
    : undefined)

/** Saved override (including managed SSH twin), falling back to the environment's own name when absent from the store. */
export const resolveRuntimeEnvironmentDisplayLabel = (
  state: { settings: OverridesSlice | null | undefined } & HostDisplayLabelIdentityState,
  environment: PublicKnownRuntimeEnvironment
): string =>
  resolveHostDisplayLabelOverride(
    state.settings,
    resolveHostDisplayLabelIdentity(toRuntimeExecutionHostId(environment.id), state, environment)
  ) ?? environment.name

let displayLabelWriteQueue: Promise<void> = Promise.resolve()

/** Serialize full-map hostSettingOverrides writes so overlapping renames and cleanups read fresh state. */
export function enqueueHostDisplayLabelWrite<T>(work: () => Promise<T>): Promise<T> {
  const run = displayLabelWriteQueue.then(work, work)
  displayLabelWriteQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

export function applyResolvedHostRename(
  settings: OverridesSlice | null | undefined,
  identity: Pick<HostDisplayLabelIdentity, 'canonicalHostId' | 'legacyRuntimeHostId'>,
  nextLabel: string
): { nextOverrides: OverridesMap; changed: boolean } {
  const existing = getHostDisplayLabelOverride(settings, identity.canonicalHostId) ?? ''
  const hasLegacy = Boolean(
    identity.legacyRuntimeHostId &&
    getHostDisplayLabelOverride(settings, identity.legacyRuntimeHostId) !== undefined
  )
  if (existing === nextLabel.trim() && !hasLegacy) {
    return { nextOverrides: settings?.hostSettingOverrides ?? {}, changed: false }
  }
  let next = applyHostRename(settings, identity.canonicalHostId, nextLabel)
  if (identity.legacyRuntimeHostId) {
    next = clearHostRename({ hostSettingOverrides: next }, identity.legacyRuntimeHostId)
  }
  return { nextOverrides: next, changed: true }
}

type ClearRemovedHostDisplayLabelState = {
  settings: OverridesSlice | null | undefined
  updateSettingsOrThrow: (updates: Pick<GlobalSettings, 'hostSettingOverrides'>) => Promise<void>
}

/** Drop only the departed host's displayLabel override; awaits a throwing write and surfaces failure when `notice` is passed. */
export function clearRemovedHostDisplayLabel(
  stateOrReader: ClearRemovedHostDisplayLabelState | (() => ClearRemovedHostDisplayLabelState),
  hostId: ExecutionHostId,
  notice?: { displayName?: string; t?: Translate }
): Promise<boolean> {
  return enqueueHostDisplayLabelWrite(async () => {
    const state = typeof stateOrReader === 'function' ? stateOrReader() : stateOrReader
    if (getHostDisplayLabelOverride(state.settings, hostId) === undefined) {
      return false
    }
    try {
      await state.updateSettingsOrThrow({
        hostSettingOverrides: clearHostRename(state.settings, hostId)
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
  })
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
