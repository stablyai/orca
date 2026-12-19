import { useEffect, useEffectEvent, useReducer, useRef, type RefObject } from 'react'
import { BRIDGE_NEW_TERMINAL_ROUTE_PARAM } from '../../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useSessionRouteRequest } from '../../../session/use-session-route-request'
import {
  shouldAutoCreateInitialSessionTerminal,
  shouldCreateRequestedSessionTerminal
} from './initial-session-terminal'

type InitialSessionTerminalAutoCreateState = {
  autoCreatedForWorktree: string | null
  sawSessionTabs: boolean
}

// Reset bookkeeping per workspace so revisits cannot inherit another route’s hydrated state.
export function createInitialSessionAutoCreateState(): InitialSessionTerminalAutoCreateState {
  return { autoCreatedForWorktree: null, sawSessionTabs: false }
}

type InitialSessionTerminalAutoCreateArgs = {
  client: unknown
  newlyCreatedWorkspace: boolean
  connState: string
  terminalsLoaded: boolean
  visibleTabCount: number
  activeHandle: string | null
  createInFlight: boolean
  stateRef: RefObject<InitialSessionTerminalAutoCreateState>
  worktreeId: string
  consumeCreationRoute: () => void
  createTerminal: () => void
}

export function useInitialSessionTerminalAutoCreate(
  args: InitialSessionTerminalAutoCreateArgs
): void {
  const {
    client,
    newlyCreatedWorkspace,
    connState,
    terminalsLoaded,
    visibleTabCount,
    activeHandle,
    createInFlight,
    stateRef,
    worktreeId
  } = args
  // Keep changing route callbacks out of effect dependencies without mutating refs during render.
  const consumeCreationRoute = useEffectEvent(args.consumeCreationRoute)
  const createTerminal = useEffectEvent(args.createTerminal)

  useEffect(() => {
    if (
      newlyCreatedWorkspace &&
      client &&
      connState === 'connected' &&
      terminalsLoaded &&
      (visibleTabCount > 0 || activeHandle !== null)
    ) {
      consumeCreationRoute()
    }
    if (
      !client ||
      !shouldAutoCreateInitialSessionTerminal({
        newlyCreatedWorkspace,
        connected: connState === 'connected',
        tabsLoaded: terminalsLoaded,
        visibleTabCount,
        hasActiveTerminalHandle: activeHandle !== null,
        createInFlight,
        sawSessionTabs: stateRef.current.sawSessionTabs,
        autoCreatedForWorktree: stateRef.current.autoCreatedForWorktree === worktreeId
      })
    ) {
      return
    }
    stateRef.current.autoCreatedForWorktree = worktreeId
    createTerminal()
  }, [
    activeHandle,
    client,
    connState,
    createInFlight,
    newlyCreatedWorkspace,
    stateRef,
    terminalsLoaded,
    visibleTabCount,
    worktreeId
  ])
}

// The page acknowledges this intent on receipt to avoid opening a second shell after a remount.
// A reconnect keeps the pending intent in the same document. A remount before creation drops it.
export function useRequestedSessionTerminal(args: {
  client: unknown
  connState: string
  terminalsLoaded: boolean
  createInFlight: boolean
  createTerminal: () => void
}): void {
  const { client, connState, terminalsLoaded, createInFlight } = args
  const request = useSessionRouteRequest(BRIDGE_NEW_TERMINAL_ROUTE_PARAM)?.value || null
  const applied = useRef<string | null>(null)
  const createTerminal = useEffectEvent(args.createTerminal)
  useEffect(() => {
    if (
      !client ||
      !shouldCreateRequestedSessionTerminal({
        request,
        appliedRequest: applied.current,
        connected: connState === 'connected',
        tabsLoaded: terminalsLoaded,
        createInFlight
      })
    ) {
      return
    }
    applied.current = request
    createTerminal()
  }, [client, connState, createInFlight, request, terminalsLoaded])
}

// Key hydration by workspace so route reuse cannot expose the previous workspace’s ready state.
export function useWorktreeSessionTabsLoaded(
  worktreeId: string
): readonly [boolean, (loaded: boolean) => void] {
  const [loadedForWorktree, setLoaded] = useReducer(
    (_current: string | null, loaded: boolean) => (loaded ? worktreeId : null),
    null
  )
  return [loadedForWorktree === worktreeId, setLoaded]
}
