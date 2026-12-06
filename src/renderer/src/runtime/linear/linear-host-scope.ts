import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getLinearExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'

export type LinearHostSettings = Pick<GlobalSettings, 'linearHostId'> | null | undefined

export function getLinearHostTarget(settings: LinearHostSettings): RuntimeClientTarget {
  return ipcOrRuntimeTargetForHostId(getLinearExecutionHostId(settings)) ?? { kind: 'local' }
}

export function getLinearRuntimeContextKey(settings: LinearHostSettings): string {
  const target = getLinearHostTarget(settings)
  return getEnvironmentRuntimeContextKey(
    target.kind === 'environment' ? target.environmentId : null
  )
}

export type LinearScopeSource = { kind: 'linear-scope'; settings: LinearHostSettings }

export function linearScopeSource(settings: LinearHostSettings): LinearScopeSource {
  return { kind: 'linear-scope', settings }
}
