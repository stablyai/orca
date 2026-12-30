import { useRef, useCallback, useState } from 'react'
import type { RouteAndItemStateModel } from '../screen-state/use-mobile-tasks-route-and-item-state'
import type { PersistedTrustedOrcaHooks } from '../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import type { LinearState } from '../mobile-tasks-provider-detail-types'
import type { RuntimeTaskSettings } from '../mobile-tasks-view-state-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'

export function useMobileTasksWorkspaceAndProjectState(model: RouteAndItemStateModel) {
  const [linearStatusPickerItem, setLinearStatusPickerItem] = useState<Extract<
    TaskItem,
    { provider: 'linear' }
  > | null>(null)
  const { mutatingStatus, tryBeginMutation } = useMobileTasksMutation()
  const [linearStates, setLinearStates] = useState<LinearState[]>([])
  const [linearStatesLoading, setLinearStatesLoading] = useState(false)
  const [linearStatesError, setLinearStatesError] = useState('')
  const [taskStateHydrated, setTaskStateHydrated] = useState(false)
  const [runtimeTaskSettings, setRuntimeTaskSettings] = useState<RuntimeTaskSettings>({})
  const [trustedOrcaHooks, setTrustedOrcaHooks] = useState<PersistedTrustedOrcaHooks>({})

  return {
    ...model,
    linearStatusPickerItem,
    setLinearStatusPickerItem,
    mutatingStatus,
    tryBeginMutation,
    linearStates,
    setLinearStates,
    linearStatesLoading,
    setLinearStatesLoading,
    linearStatesError,
    setLinearStatesError,
    taskStateHydrated,
    setTaskStateHydrated,
    runtimeTaskSettings,
    setRuntimeTaskSettings,
    trustedOrcaHooks,
    setTrustedOrcaHooks
  }
}

export type WorkspaceAndProjectStateModel = ReturnType<
  typeof useMobileTasksWorkspaceAndProjectState
>

export function useMobileTasksMutation() {
  const inFlight = useRef(false)
  const [mutatingStatus, setMutatingStatus] = useState(false)
  const tryBeginMutation = useCallback(() => {
    if (inFlight.current) {
      return null
    }
    inFlight.current = true
    setMutatingStatus(true)
    let finished = false
    return () => {
      if (finished) {
        return
      }
      finished = true
      inFlight.current = false
      setMutatingStatus(false)
    }
  }, [])
  return { mutatingStatus, tryBeginMutation }
}
