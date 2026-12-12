import { useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { extractRuntimeTransportDiagnostics } from '@/runtime/hosts/connections/runtime-status-probe-diagnostics'
import { useAppStore } from '@/store/index'

import { describeRuntimeCompatBlock } from '@/runtime/hosts/display/runtime-host-copy'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { evaluateHostDetails, type RuntimeHostDetails } from './runtime-environment-host-details'
import { LOCAL_RUNTIME_VALUE, NO_RUNTIME_VALUE } from './runtime-environment-selection'
import {
  refreshRuntimeProjectWorktreesAndLineage,
  withRuntimeSidebarRepos
} from '@/hooks/ipc-events/workspace-catalog/runtime-project-refresh-scheduler'

type RuntimeEnvironmentConnectionActionParams = {
  allowLocalRuntime: boolean
  mountedRef: MutableRefObject<boolean>
  setDetailsByEnvironmentId: Dispatch<SetStateAction<Record<string, RuntimeHostDetails>>>
  setActiveRuntimeEnvironmentPreference: (environmentId: string | null) => Promise<boolean>
  getEnvironmentLabel: (value: string) => string
}

export function useRuntimeEnvironmentConnectionActions({
  allowLocalRuntime,
  mountedRef,
  setDetailsByEnvironmentId,
  setActiveRuntimeEnvironmentPreference,
  getEnvironmentLabel
}: RuntimeEnvironmentConnectionActionParams) {
  const t = useTranslate()
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [switchingValue, setSwitchingValue] = useState<string | null>(null)
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)

  const disconnectEnvironment = async (
    environment: PublicKnownRuntimeEnvironment
  ): Promise<boolean> => {
    setDisconnectingId(environment.id)
    setSwitchError(null)
    try {
      await window.api.runtimeEnvironments.disconnect({ selector: environment.id })
      // Disconnect retains the saved server; refresh attachment status only.
      await useAppStore.getState().readRuntimeHostStatusSnapshots()
      if (mountedRef.current) {
        setDetailsByEnvironmentId((current) => ({
          ...current,
          [environment.id]: {
            status: 'error',
            runtimeStatus: null,
            remoteControl: null,
            compatibility: null,
            error: null
          }
        }))
        toast.success(
          t(
            'auto.components.settings.RuntimeEnvironmentsPane.disconnectedServer',
            'Disconnected from {{value0}}.',
            { value0: environment.name }
          )
        )
      }
      return true
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t(
              'auto.components.settings.RuntimeEnvironmentsPane.actionErrors.disconnectFailed',
              'Failed to disconnect server.'
            )
      if (mountedRef.current) {
        setSwitchError(message)
        toast.error(message)
      }
      return false
    } finally {
      if (mountedRef.current) {
        setDisconnectingId(null)
      }
    }
  }

  const connectEnvironment = async (
    environment: PublicKnownRuntimeEnvironment
  ): Promise<boolean> => {
    setConnectingId(environment.id)
    setSwitchError(null)
    try {
      const response = await window.api.runtimeEnvironments.connect({
        selector: environment.id,
        timeoutMs: 15_000
      })
      const runtimeStatus = unwrapRuntimeRpcResult<RuntimeStatus>(response)
      const compatibility = evaluateHostDetails(runtimeStatus)
      // Connect verifies reachability; only a row's default action changes the default host.
      await useAppStore.getState().readRuntimeHostStatusSnapshots()
      if (mountedRef.current) {
        setDetailsByEnvironmentId((current) => ({
          ...current,
          [environment.id]: {
            status: 'ready',
            runtimeStatus,
            remoteControl: runtimeStatus.remoteControl ?? null,
            compatibility,
            error: null
          }
        }))
      }
      if (compatibility.kind === 'blocked') {
        const message = describeRuntimeCompatBlock(compatibility)
        if (mountedRef.current) {
          setSwitchError(message)
          toast.error(message)
        }
        return false
      }
      const store = useAppStore.getState()
      // Connected hosts contribute projects even when they are not the default server.
      await withRuntimeSidebarRepos(environment.id, store.fetchRuntimeEnvironmentRepos, (repos) =>
        refreshRuntimeProjectWorktreesAndLineage(
          environment.id,
          repos,
          (repoId, options) => useAppStore.getState().fetchWorktrees(repoId, options),
          (options) => useAppStore.getState().fetchWorktreeLineage(options)
        )
      )
      if (mountedRef.current) {
        toast.success(
          t(
            'auto.components.settings.RuntimeEnvironmentsPane.runtimeReachable',
            '{{value0}} is reachable.',
            { value0: environment.name }
          )
        )
      }
      return true
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t(
              'auto.components.settings.RuntimeEnvironmentsPane.actionErrors.connectFailed',
              'Failed to connect server.'
            )
      const remoteControl = extractRuntimeTransportDiagnostics(error)
      await useAppStore.getState().readRuntimeHostStatusSnapshots()
      if (mountedRef.current) {
        setDetailsByEnvironmentId((current) => ({
          ...current,
          [environment.id]: {
            status: 'error',
            runtimeStatus: null,
            remoteControl: remoteControl ?? null,
            compatibility: null,
            error: message
          }
        }))
        setSwitchError(message)
        toast.error(message)
      }
      return false
    } finally {
      if (mountedRef.current) {
        setConnectingId(null)
      }
    }
  }

  const switchToValue = async (value: string): Promise<boolean> => {
    if (value === NO_RUNTIME_VALUE) {
      return false
    }
    setSwitchingValue(value)
    setSwitchError(null)
    try {
      const switched = await setActiveRuntimeEnvironmentPreference(
        allowLocalRuntime && value === LOCAL_RUNTIME_VALUE ? null : value
      )
      if (switched) {
        if (mountedRef.current) {
          toast.success(
            t(
              'auto.components.settings.RuntimeEnvironmentsPane.99ac81fb43',
              'Switched to {{value0}}.',
              { value0: getEnvironmentLabel(value) }
            )
          )
        }
        return true
      }
      if (mountedRef.current) {
        setSwitchError(
          t(
            'auto.components.settings.RuntimeEnvironmentsPane.actionErrors.switchBlocked',
            'Could not switch servers. Fix the issue and try again.'
          )
        )
      }
      return false
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t(
              'auto.components.settings.RuntimeEnvironmentsPane.actionErrors.switchFailed',
              'Failed to switch servers.'
            )
      if (mountedRef.current) {
        setSwitchError(message)
        toast.error(message)
      }
      return false
    } finally {
      if (mountedRef.current) {
        setSwitchingValue(null)
      }
    }
  }

  return {
    connectingId,
    switchingValue,
    disconnectingId,
    switchError,
    setSwitchError,
    connectEnvironment,
    disconnectEnvironment,
    switchToValue
  }
}
