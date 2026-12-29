import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState } from './connection-state'

// Forward replacement dial states before binding; connected stays with migration so UI cannot advertise a session still rejecting requests.
const DIAL_PHASES: ConnectionState[] = ['connecting', 'handshaking', 'reconnecting']

export type MigrationDialStateForwarder = {
  forwarded: () => boolean
  stop: () => void
}

// Forward only from idle until connected; active/reconnecting sessions already own state, and competing publishers would flicker.
function canForward(started: boolean, state: ConnectionState, suspended: boolean): boolean {
  if (suspended) {
    return true
  }
  return started ? state !== 'connected' : state === 'disconnected'
}

export function forwardMigrationDialState(args: {
  session: RpcClient
  snapshot: () => { state: ConnectionState; suspended: boolean }
  publish: (state: ConnectionState) => void
}): MigrationDialStateForwarder {
  let started = false
  let stopped = false
  const forward = (next: ConnectionState): void => {
    if (stopped || !DIAL_PHASES.includes(next)) {
      return
    }
    const { state, suspended } = args.snapshot()
    if (!canForward(started, state, suspended)) {
      return
    }
    started = true
    args.publish(next)
  }
  const unsubscribe = args.session.onStateChange(forward)
  // Why: a relay session starts in connecting without publishing it; idle would read Disconnected until the hello.
  forward(args.session.getState())
  return {
    forwarded: () => started,
    stop: () => {
      stopped = true
      unsubscribe()
    }
  }
}

export function bindLogicalSessionListeners(args: {
  session: RpcClient
  isCurrent: () => boolean
  onState: (next: ConnectionState) => void
  onInbound: () => void
}): () => void {
  const unsubState = args.session.onStateChange((next) => {
    if (args.isCurrent()) {
      args.onState(next)
    }
  })
  const unsubInbound = args.session.onInbound?.(() => {
    if (args.isCurrent()) {
      args.onInbound()
    }
  })
  return () => {
    unsubState()
    unsubInbound?.()
  }
}

export function endMigrationDialForwarding(args: {
  forwarder: MigrationDialStateForwarder
  failed: boolean
  state: ConnectionState
  clearMigration: () => void
  publishDisconnected: () => void
}): void {
  args.forwarder.stop()
  if (args.failed) {
    args.clearMigration()
  }
  // Undo only forwarded phases; a connected state from the previous session outranks the failed dial.
  if (args.failed && args.forwarder.forwarded() && args.state !== 'connected') {
    args.publishDisconnected()
  }
}

export function createMigrationAbortSubscription(
  stateListeners: Set<(state: ConnectionState) => void>,
  inboundListeners: Set<() => void>,
  extraSubscribe?: (check: () => void) => () => void
): (check: () => void) => () => void {
  return (check) => {
    const onState = () => check()
    stateListeners.add(onState)
    inboundListeners.add(check)
    const unsubExtra = extraSubscribe?.(check)
    return () => {
      stateListeners.delete(onState)
      inboundListeners.delete(check)
      unsubExtra?.()
    }
  }
}
