import { useAppStore } from '@/store/index'
import {
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getManagedOrcadSshTargetId } from '../../../../../../shared/execution-host/managed-orcad-execution-host'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type {
  PredictiveEchoMode,
  PredictiveEchoStyle
} from '../../../../../../shared/terminal/predictive-echo/contracts'
import {
  parsePredictiveEchoMode,
  parsePredictiveEchoStyle,
  resolveEffectivePredictiveEchoMode,
  resolveEffectivePredictiveEchoStyle
} from '../../../../../../shared/terminal/predictive-echo/settings'

type SettingsListener = () => void
type HostOverridesMap = GlobalSettings['hostSettingOverrides']

const listeners = new Set<SettingsListener>()
let storeUnsubscribe: (() => void) | null = null
let lastSettings: GlobalSettings | null | undefined
let lastGlobalMode: PredictiveEchoMode | undefined
let lastGlobalStyle: PredictiveEchoStyle | undefined
let lastHostOverrides: HostOverridesMap

function hostPredictiveEchoOverridesEqual(a: HostOverridesMap, b: HostOverridesMap): boolean {
  if (a === b) {
    return true
  }
  const bMap = b ? new Map(Object.entries(b)) : null
  if (a) {
    for (const [key, entry] of Object.entries(a)) {
      if (
        parsePredictiveEchoMode(entry?.terminalRemotePredictiveEcho) !==
        parsePredictiveEchoMode(bMap?.get(key)?.terminalRemotePredictiveEcho)
      ) {
        return false
      }
    }
  }
  if (bMap) {
    for (const [key, entry] of bMap) {
      if (
        (!a || !Object.hasOwn(a, key)) &&
        parsePredictiveEchoMode(entry?.terminalRemotePredictiveEcho) !== undefined
      ) {
        return false
      }
    }
  }
  return true
}

/** Single shared Zustand subscription fanned out to remote panes only when predictive-echo settings change. */
export function subscribePredictiveEchoSettings(listener: SettingsListener): () => void {
  listeners.add(listener)
  if (!storeUnsubscribe) {
    const initial = useAppStore.getState().settings
    lastSettings = initial
    lastGlobalMode = parsePredictiveEchoMode(initial?.terminalRemotePredictiveEcho)
    lastGlobalStyle = parsePredictiveEchoStyle(initial?.terminalRemotePredictiveEchoStyle)
    lastHostOverrides = initial?.hostSettingOverrides
    storeUnsubscribe = useAppStore.subscribe((state) => {
      const next = state.settings
      if (next === lastSettings) {
        return
      }
      lastSettings = next
      const nextMode = parsePredictiveEchoMode(next?.terminalRemotePredictiveEcho)
      const nextStyle = parsePredictiveEchoStyle(next?.terminalRemotePredictiveEchoStyle)
      const nextHostOverrides = next?.hostSettingOverrides
      if (
        nextMode === lastGlobalMode &&
        nextStyle === lastGlobalStyle &&
        hostPredictiveEchoOverridesEqual(lastHostOverrides, nextHostOverrides)
      ) {
        lastHostOverrides = nextHostOverrides
        return
      }
      lastGlobalMode = nextMode
      lastGlobalStyle = nextStyle
      lastHostOverrides = nextHostOverrides
      for (const notify of listeners) {
        notify()
      }
    })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && storeUnsubscribe) {
      storeUnsubscribe()
      storeUnsubscribe = null
      lastSettings = undefined
      lastGlobalMode = undefined
      lastGlobalStyle = undefined
      lastHostOverrides = undefined
    }
  }
}

export function readPanePredictiveEchoConfig(params: {
  executionHostId?: string | null
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
}): { mode: PredictiveEchoMode; style: PredictiveEchoStyle } {
  const state = useAppStore.getState()
  const candidates: ExecutionHostId[] = []
  const push = (id: ExecutionHostId): void => {
    if (!candidates.includes(id)) {
      candidates.push(id)
    }
  }
  const parsed = parseRoutableExecutionHostId(params.executionHostId)
  if (parsed && parsed.kind !== 'local') {
    push(
      parsed.kind === 'ssh'
        ? toSshExecutionHostId(parsed.targetId)
        : toRuntimeExecutionHostId(parsed.environmentId)
    )
  }
  if (params.connectionId) {
    push(toSshExecutionHostId(params.connectionId))
  }
  if (params.runtimeEnvironmentId) {
    push(toRuntimeExecutionHostId(params.runtimeEnvironmentId))
    const env = state.runtimeEnvironments.find((entry) => entry.id === params.runtimeEnvironmentId)
    const managedSshTargetId = env ? getManagedOrcadSshTargetId(env) : null
    if (managedSshTargetId) {
      push(toSshExecutionHostId(managedSshTargetId))
    }
  }
  return {
    mode: resolveEffectivePredictiveEchoMode(state.settings, candidates[0], candidates.slice(1)),
    style: resolveEffectivePredictiveEchoStyle(state.settings)
  }
}
