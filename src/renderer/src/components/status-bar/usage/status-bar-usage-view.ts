import { useLayoutEffect, useSyncExternalStore } from 'react'
import type { StatusBarController } from '../composition/use-status-bar-controller'

export type StatusBarUsageView = Pick<
  StatusBarController,
  | 'answeredUsageProviders'
  | 'anyFetching'
  | 'anyVisible'
  | 'availableUsageProviders'
  | 'expectedUsageProviders'
  | 'geminiApp'
  | 'hasVisibleUsageMeters'
  | 'isEmptyUsageState'
  | 'isRefreshing'
  | 'pendingUsageProviders'
  | 'remoteOwner'
  | 'rosterProviders'
  | 'showEmptyUsageCta'
  | 'statusBarUsageMode'
  | 'usageLoading'
  | 'usageSurface'
  | 'usagePercentageDisplay'
> & {
  ownerUsage: Pick<StatusBarController['ownerUsage'], 'rateLimits' | 'remoteUnreachable'>
}

let currentView: StatusBarUsageView | null = null
const listeners = new Set<() => void>()

function publish(next: StatusBarUsageView | null): void {
  if (currentView !== next) {
    currentView = next
    listeners.forEach((listener) => listener())
  }
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const getSnapshot = (): StatusBarUsageView | null => currentView

export function usePublishStatusBarUsageView(view: StatusBarUsageView | null): void {
  useLayoutEffect(() => publish(view), [view])
  useLayoutEffect(() => () => publish(null), [])
}

export const useStatusBarUsageView = (): StatusBarUsageView | null =>
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
