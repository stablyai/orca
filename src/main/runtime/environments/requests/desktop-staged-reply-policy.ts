import {
  remoteRuntimeOneLinkFor,
  sendRemoteRuntimeRequestOnOneLink
} from '#shared/remote-runtime/control/remote-runtime-one-link'
import type { SharedControlRequestHandler } from '#shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES as BASE_CAPS } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import {
  readStagedReplyWithBudget,
  sendSharedControlRequestInParts,
  type StagedReplyOutcome,
  type StagedReplyRefusal
} from '#shared/remote-runtime/requests/runtime-rpc-staged-reply-adapter'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import * as staged from '#shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { recordRemoteOutcome } from '../../../telemetry/remote-outcome-rollup'
import type { RuntimeEnvironmentCall } from './runtime-environment-call'

const DEDICATED_CAPS: readonly RuntimeCapability[] = [
  ...BASE_CAPS,
  staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
]
const recordBotItemOutcome = (o: StagedReplyOutcome): void =>
  void recordRemoteOutcome(`bot_item_staged_reply_${o}`)

// Each method opts into staging independently of outcome telemetry.
const METHODS = new Map<string, typeof recordBotItemOutcome | undefined>([
  ['bots.items.owner.show', recordBotItemOutcome],
  ['bots.items.owner.list', recordBotItemOutcome],
  ['aiVault.listSessions', undefined]
])

export const desktopDedicatedCapabilitiesForMethod = (m: string): readonly RuntimeCapability[] =>
  METHODS.has(m) ? DEDICATED_CAPS : BASE_CAPS

/** One per connection: it remembers a refusal to answer in parts. */
export function createDesktopSharedControlRequestHandler(): SharedControlRequestHandler {
  const refusal: StagedReplyRefusal = {}
  return (raw, guard, ...a) =>
    !METHODS.has(a[0]) || a[5]?.binaryChannel !== undefined
      ? raw(...a)
      : sendSharedControlRequestInParts(refusal, raw, guard, METHODS.get(a[0]), ...a)
}

export async function sendDesktopOneShotRequest(
  conn: PairedRuntimeConnection,
  call: RuntimeEnvironmentCall,
  validateStatus?: Parameters<typeof sendRemoteRuntimeRequestOnSocket>[5]
): Promise<RuntimeRpcResponse<unknown>> {
  const {
    method,
    params,
    timeoutMs,
    envelope,
    signal,
    prepareRequest,
    prepareGuard,
    responseTimeoutMs
  } = call
  // One-link already reads the parts and records the outcome on shared control.
  const link = METHODS.has(method) && remoteRuntimeOneLinkFor(conn)
  if (link) {
    signal?.throwIfAborted()
    return sendRemoteRuntimeRequestOnOneLink(link, { ...call, validateStatus })
  }
  let deadline = performance.now() + (responseTimeoutMs ?? timeoutMs)
  const response = await sendRemoteRuntimeRequestOnSocket(
    conn,
    method,
    params,
    timeoutMs,
    envelope,
    validateStatus,
    signal,
    desktopDedicatedCapabilitiesForMethod(method),
    undefined,
    prepareRequest,
    undefined,
    prepareGuard,
    responseTimeoutMs,
    (responseDeadline) => {
      deadline = responseDeadline
    }
  )
  return METHODS.has(method)
    ? readStagedReplyWithBudget(
        response,
        staged.RUNTIME_RPC_REPLY_STAGED_CODE,
        deadline,
        signal,
        (part, ms) =>
          sendRemoteRuntimeRequestOnSocket<staged.RuntimeRpcStagedReplyPart>(
            conn,
            staged.RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
            part,
            ms,
            undefined,
            undefined,
            signal,
            BASE_CAPS
          ),
        METHODS.get(method)
      )
    : response
}
