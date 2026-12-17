import { useSyncExternalStore } from 'react'
import type { ConnectorAccessRequest } from '../../../shared/connector-bot-access-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

/** A request as a host listed it: answered on that host, for that host's bot. */
export type HostAccessRequest = ConnectorAccessRequest & { hostId: ExecutionHostId }

export const NO_REQUESTS: readonly HostAccessRequest[] = []

let requests: readonly HostAccessRequest[] = NO_REQUESTS
const listeners = new Set<() => void>()

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setRequests(next: readonly HostAccessRequest[]): void {
  requests = next
  listeners.forEach((listener) => listener())
}

export const readRequests = (): readonly HostAccessRequest[] => requests
const subscribeToNothing = (): (() => void) => () => {}
const readNoRequests = (): readonly HostAccessRequest[] => NO_REQUESTS

export function useAccessRequests(enabled = true): readonly HostAccessRequest[] {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeToNothing,
    enabled ? readRequests : readNoRequests
  )
}
