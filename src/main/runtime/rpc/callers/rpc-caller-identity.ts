/** Transport-proven identity, never request params, controls durable ledger namespaces and whose view a launch moves. */

import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'

export type RpcCallerIdentity =
  /** The `orca` CLI over the runtime socket, and the in-process bridges that relay it.
   *  `unconfirmed`: relayed by an older Orca that does not say whether an agent or a person called. */
  | { kind: 'local-cli'; unconfirmed?: true }
  /** All local IPC windows share identity across reload and app restart. */
  | { kind: 'desktop' }
  /** A paired phone or remote desktop, by its device subject, which survives credential rotation.
   *  `agent`: the orca CLI calling with that device's pairing (`--environment`), not the person using it. */
  | { kind: 'paired-device'; deviceId: string; agent?: true }

export const DESKTOP_RPC_CALLER: RpcCallerIdentity = { kind: 'desktop' }
/** Stamped by the owner-token runtime socket, which only the local `orca` CLI holds. */
export const LOCAL_CLI_RPC_CALLER: RpcCallerIdentity = { kind: 'local-cli' }
export const UNCONFIRMED_AGENT_RPC_CALLER: RpcCallerIdentity = {
  kind: 'local-cli',
  unconfirmed: true
}

/** The orca CLI agents run, on this host or over a device's pairing; people's windows and phones are not. */
export function isAgentRpcCaller(caller: RpcCallerIdentity | undefined): boolean {
  return caller?.kind === 'local-cli' || (caller?.kind === 'paired-device' && caller.agent === true)
}

/** For decisions that must not mistake a person's relayed call for an agent's. */
export function isConfirmedAgentRpcCaller(caller: RpcCallerIdentity | undefined): boolean {
  return isAgentRpcCaller(caller) && !(caller?.kind === 'local-cli' && caller.unconfirmed)
}

/** A person's window, phone or paired desktop, as opposed to the CLI and plugins. */
export function isPersonRpcCaller(context: {
  caller?: RpcCallerIdentity
  plugin?: unknown
}): boolean {
  return (
    context.caller !== undefined &&
    !isAgentRpcCaller(context.caller) &&
    context.plugin === undefined
  )
}

export function projectRemovalRpcCaller(context: {
  caller?: RpcCallerIdentity
  plugin?: unknown
}): 'window' | 'cli' | 'rpc' {
  if (context.plugin !== undefined) {
    return 'rpc'
  }
  if (isAgentRpcCaller(context.caller)) {
    return 'cli'
  }
  return context.caller?.kind === 'desktop' ? 'window' : 'rpc'
}

/** Trust explicit transport identity; unnamed declared clients have none. Temporarily, no declared client means local CLI.
 * The runtime socket stamps local-cli explicitly; plugin approval never trusts identity alone (it needs the approve fingerprint). */
export function resolveRpcCallerIdentity(
  transport:
    | {
        caller?: RpcCallerIdentity
        clientKind?: 'mobile' | 'runtime'
        pairedDeviceId?: string
        clientCapabilities?: readonly string[]
      }
    | undefined
): RpcCallerIdentity | undefined {
  if (transport?.caller) {
    return transport.caller
  }
  const deviceId = transport?.pairedDeviceId?.trim()
  if (deviceId) {
    // Leaving the claim out only lets the caller act as the person (view-following, taking a page back from an agent).
    return transport?.clientCapabilities?.includes(CLI_AGENT_CALLER_CLIENT_CAPABILITY)
      ? { kind: 'paired-device', deviceId, agent: true }
      : { kind: 'paired-device', deviceId }
  }
  return transport?.clientKind === undefined ? { kind: 'local-cli' } : undefined
}

/** Permanent durable-ledger keys: existing CLI and device rows must remain addressable across versions. */
export function rpcCallerOperationKey(caller: RpcCallerIdentity): string {
  switch (caller.kind) {
    case 'local-cli':
      return 'trusted-local:runtime'
    case 'desktop':
      return 'trusted-local:desktop'
    case 'paired-device':
      return caller.deviceId
  }
}
