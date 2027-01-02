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
  type StagedReplyMethodPolicy,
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
const BOT_ITEM_POLICY: StagedReplyMethodPolicy = {
  onOutcome: (o) => void recordRemoteOutcome(`bot_item_staged_reply_${o}`)
}
// Parsing the list and copying it to the renderer each hold the main process in one block.
const MAX_SESSION_LIST_CHARS = 6 * 1024 * 1024

const METHODS = new Map<string, StagedReplyMethodPolicy>([
  ['bots.items.owner.show', BOT_ITEM_POLICY],
  ['bots.items.owner.list', BOT_ITEM_POLICY],
  ['bots.chatTree', { maxLength: MAX_SESSION_LIST_CHARS }],
  ['aiVault.listSessions', { maxLength: MAX_SESSION_LIST_CHARS }]
])

export const desktopDedicatedCapabilitiesForMethod = (
  m: string,
  baseCapabilities: readonly RuntimeCapability[] = BASE_CAPS
): readonly RuntimeCapability[] =>
  METHODS.has(m)
    ? baseCapabilities === BASE_CAPS
      ? DEDICATED_CAPS
      : [...baseCapabilities, staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY]
    : baseCapabilities

/** One per connection: it remembers a refusal to answer in parts. */
export function createDesktopSharedControlRequestHandler(): SharedControlRequestHandler {
  const refusal: StagedReplyRefusal = {}
  return (raw, guard, ...a) => {
    const policy = METHODS.get(a[0])
    return !policy || a[5]?.binaryChannel !== undefined
      ? raw(...a)
      : sendSharedControlRequestInParts(refusal, raw, guard, policy, ...a)
  }
}

export async function sendDesktopOneShotRequest(
  conn: PairedRuntimeConnection,
  call: RuntimeEnvironmentCall,
  validateStatus?: Parameters<typeof sendRemoteRuntimeRequestOnSocket>[5],
  baseCapabilities: readonly RuntimeCapability[] = BASE_CAPS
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
  const policy = METHODS.get(method)
  const link = policy && remoteRuntimeOneLinkFor(conn)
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
    desktopDedicatedCapabilitiesForMethod(method, baseCapabilities),
    undefined,
    prepareRequest,
    undefined,
    prepareGuard,
    responseTimeoutMs,
    (responseDeadline) => {
      deadline = responseDeadline
    },
    call.onDispatched
  )
  return policy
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
            baseCapabilities
          ),
        policy
      )
    : response
}
