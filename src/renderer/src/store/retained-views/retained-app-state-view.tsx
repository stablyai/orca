import { useMemo, type ReactNode } from 'react'
import { create } from 'zustand'
import { useAppStore } from '../index'
import type { AppState } from '../types'
import { captureAgentStatusView } from '../slices/agent-status/status-ownership/agent-status-transaction-owner'
import {
  readRuntimeStatuses,
  retainRuntimeStatusesForView
} from '../slices/runtime-status/views/runtime-status-owner'
import { AppStateViewContext, type AppStateView } from './app-state-view'

function resolveAppStateView(active: boolean): AppStateView {
  if (active) {
    return useAppStore
  }
  const snapshot = captureAgentStatusView(useAppStore.getState())
  const view = create<AppState>(() => snapshot)
  retainRuntimeStatusesForView(view, readRuntimeStatuses())
  return view
}

/** Live app store while `active`; immutable snapshot view while retained hidden so subscribers detach. */
export function useRetainedAppStateView(active: boolean): AppStateView {
  return useMemo(() => resolveAppStateView(active), [active])
}

/** Provides a frozen AppStateView while hidden and resumes live subscriptions on reveal. */
export function RetainedAppStateView({
  active,
  children
}: {
  active: boolean
  children: ReactNode
}): React.JSX.Element {
  const store = useRetainedAppStateView(active)
  return <AppStateViewContext.Provider value={store}>{children}</AppStateViewContext.Provider>
}
