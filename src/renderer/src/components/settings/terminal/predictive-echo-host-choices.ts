import {
  isOwnedSshTargetId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getManagedOrcadSshTargetId } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AppState } from '@/store/types'
import {
  CLIENT_DEFAULT_SCOPE,
  type HostSettingScope
} from '../workspaces/directory/host-scoped-setting-scope'

type RemoteHostChoice = {
  id: HostSettingScope
  label: string
  aliasHostIds: readonly ExecutionHostId[]
}

/** All remote hosts, then each one: a server that Orca runs over SSH is one choice covering both of its hosts. */
export function predictiveEchoHostChoices({
  defaultScopeLabel,
  hostOverrides,
  runtimeEnvironments,
  sshTargetLabels
}: {
  defaultScopeLabel: string
  hostOverrides: GlobalSettings['hostSettingOverrides']
  runtimeEnvironments: AppState['runtimeEnvironments']
  sshTargetLabels: AppState['sshTargetLabels']
}): RemoteHostChoice[] {
  const labelOverrides = getHostDisplayLabelOverrides({ hostSettingOverrides: hostOverrides })
  const next: RemoteHostChoice[] = [
    { id: CLIENT_DEFAULT_SCOPE, label: defaultScopeLabel, aliasHostIds: [] }
  ]
  const managedBySshTarget = new Map<string, { id: string; name: string }>()
  for (const env of runtimeEnvironments) {
    if (isWslHostRuntimeEnvironment(env)) {
      continue
    }
    const managedSshTargetId = getManagedOrcadSshTargetId(env)
    if (managedSshTargetId) {
      managedBySshTarget.set(managedSshTargetId, { id: env.id, name: env.name })
    }
  }
  const emittedRuntimeIds = new Set<string>()
  for (const [targetId, fallbackLabel] of sshTargetLabels) {
    if (isOwnedSshTargetId(targetId)) {
      continue
    }
    const sshHostId = toSshExecutionHostId(targetId)
    const managed = managedBySshTarget.get(targetId)
    if (managed) {
      emittedRuntimeIds.add(managed.id)
      const runtimeHostId = toRuntimeExecutionHostId(managed.id)
      next.push({
        id: runtimeHostId,
        aliasHostIds: [sshHostId],
        label:
          labelOverrides.get(runtimeHostId) ??
          labelOverrides.get(sshHostId) ??
          (fallbackLabel || managed.name || targetId)
      })
    } else {
      next.push({
        id: sshHostId,
        aliasHostIds: [],
        label: labelOverrides.get(sshHostId) ?? (fallbackLabel || targetId)
      })
    }
  }
  for (const env of runtimeEnvironments) {
    if (isWslHostRuntimeEnvironment(env) || emittedRuntimeIds.has(env.id)) {
      continue
    }
    const runtimeHostId = toRuntimeExecutionHostId(env.id)
    const managedSshTargetId = getManagedOrcadSshTargetId(env)
    const aliasSshHostId = managedSshTargetId ? toSshExecutionHostId(managedSshTargetId) : null
    next.push({
      id: runtimeHostId,
      aliasHostIds: aliasSshHostId ? [aliasSshHostId] : [],
      label:
        labelOverrides.get(runtimeHostId) ??
        (aliasSshHostId ? labelOverrides.get(aliasSshHostId) : undefined) ??
        (env.name || env.id)
    })
  }
  return next
}
