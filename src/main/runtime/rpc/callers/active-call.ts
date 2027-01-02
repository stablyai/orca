import { AsyncLocalStorage } from 'node:async_hooks'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { isAgentRpcCaller, type RpcCallerIdentity } from './rpc-caller-identity'

export type ActiveRpcDesktopBridgeRequester = {
  peerKey?: string
  agentSessionId?: string
  terminalHandle?: string
}

export type RpcCallRecord = {
  mobileFiles: boolean
  caller: RpcCallerIdentity | undefined
  agentSessionId: string | undefined
  /** The desktop installation a paired device's socket declared, when it declared one. */
  clientInstanceId?: string
  desktopBridgeRequester?: ActiveRpcDesktopBridgeRequester
  /** The teammate who acts, by the share their device signed in with; absent for the owner. */
  teammate?: string
}

// Lets code far below a handler tell an agent's CLI call from a person's relayed input.
const activeCall = new AsyncLocalStorage<RpcCallRecord & { browserLifetime?: AbortSignal }>()

export function currentRpcCallRecord(): RpcCallRecord | undefined {
  const current = activeCall.getStore()
  if (!current?.browserLifetime) {
    return current
  }
  const { browserLifetime: _, ...record } = current
  return record
}

export function runWithBrowserRpcCall<T>(
  record: RpcCallRecord | undefined,
  browserLifetime: AbortSignal,
  run: () => T
): T {
  return activeCall.run(
    {
      ...(record ?? { caller: undefined, agentSessionId: undefined, mobileFiles: false }),
      browserLifetime
    },
    run
  )
}

export function browserCallLifetime(): AbortSignal | undefined {
  return activeCall.getStore()?.browserLifetime
}

export function outsideBrowserCallLifetime<T>(work: () => T): T {
  const record = activeCall.getStore()
  return record?.browserLifetime
    ? activeCall.run({ ...record, browserLifetime: undefined }, work)
    : work()
}

export function runWithActiveRpcCaller<T>(
  caller: RpcCallerIdentity | undefined,
  run: () => T,
  claimedAgentSessionId?: string,
  clientInstanceId?: string,
  mobileFiles = false,
  desktopBridgeRequester?: ActiveRpcDesktopBridgeRequester,
  teammate?: string
): T {
  // Only this host's CLI can name a chat here; as in the handoff card, other callers act for a person.
  const agentSessionId =
    caller?.kind === 'local-cli' && claimedAgentSessionId && isOrcaSessionId(claimedAgentSessionId)
      ? claimedAgentSessionId
      : undefined
  return activeCall.run(
    {
      caller,
      agentSessionId,
      mobileFiles,
      ...(clientInstanceId ? { clientInstanceId } : {}),
      ...(desktopBridgeRequester ? { desktopBridgeRequester } : {}),
      ...(teammate ? { teammate } : {})
    },
    run
  )
}

/** The caller of the RPC handler this code runs under; undefined outside any handler. */
export function getActiveRpcCaller(): RpcCallerIdentity | undefined {
  return activeCall.getStore()?.caller
}

export function isMobileFileCall(): boolean {
  return activeCall.getStore()?.mobileFiles === true
}

export function getActiveRpcClientInstanceId(): string | undefined {
  return activeCall.getStore()?.clientInstanceId
}

/** The chat whose agent sent this call, as its CLI claims it: display attribution, never authority. */
export function getActiveRpcAgentSessionId(): string | undefined {
  return activeCall.getStore()?.agentSessionId
}

/** Paired desktop or local CLI session/terminal driving the current RPC handler, for SSH bridge routing. */
export function getActiveRpcDesktopBridgeRequester(): ActiveRpcDesktopBridgeRequester | undefined {
  return activeCall.getStore()?.desktopBridgeRequester
}

/** Who acts in this call: an agent or a typed command, a teammate's account, or the owner; undefined outside
 *  any call. */
export function getActiveRpcActor():
  | { kind: 'agent' | 'owner' }
  | { kind: 'teammate'; accountId: string }
  | undefined {
  const call = activeCall.getStore()
  if (!call) {
    return undefined
  }
  if (isAgentRpcCaller(call.caller)) {
    return { kind: 'agent' }
  }
  return call.teammate ? { kind: 'teammate', accountId: call.teammate } : { kind: 'owner' }
}

/** Runs what no caller asked for now, such as a delivery handled by a loop that a call once started. */
export function outsideActiveRpcCall<T>(run: () => T): T {
  return activeCall.exit(run)
}

/** Re-enters this call later, for work a queue runs from inside another caller's call. */
export function captureActiveRpcCall(): <T>(run: () => T) => T {
  const call = activeCall.getStore()
  return (run) => (call ? activeCall.run(call, run) : activeCall.exit(run))
}
