import {
  remoteRuntimeOneLinkFor,
  sendRemoteRuntimeRequestOnOneLink
} from '#shared/remote-runtime/control/remote-runtime-one-link'
import type {
  SharedControlRawRequest,
  SharedControlRequestHandler
} from '#shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES as BASE_CAPS } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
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

export const desktopDedicatedCapabilitiesForMethod = (m: string): readonly RuntimeCapability[] =>
  METHODS.has(m) ? DEDICATED_CAPS : BASE_CAPS

/** One per connection: it remembers a refusal to answer in parts. */
export function createDesktopSharedControlRequestHandler(): SharedControlRequestHandler {
  const refusal: StagedReplyRefusal = {}
  // The host keeps four caller-read replies per device, across all methods.
  const slots = new PrioritySemaphore(4)
  const active = new Set<Promise<void>>()
  return async <T>(...[raw, guard, ...args]: Parameters<SharedControlRequestHandler>) => {
    const policy = METHODS.get(args[0])
    if (!policy || args[5]?.binaryChannel !== undefined) {
      return raw<T>(...args)
    }

    const waiting = new AbortController()
    const done = Promise.withResolvers<void>()
    let permit: Promise<() => void> | undefined
    let held = false
    const limited: SharedControlRawRequest = async <R>(
      ...call: Parameters<SharedControlRawRequest>
    ) => {
      if (call[0] !== staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD) {
        return raw<R>(...call)
      }
      const send = call[5]
      call[5] = {
        ...send,
        // Queue inside the pending request so timeout, abort and socket close still settle it.
        prepareGuard: async (conn) => {
          permit ??= slots.acquire(0, waiting.signal)
          await permit
          waiting.signal.throwIfAborted()
          active.add(done.promise)
          return send?.prepareGuard?.(conn) ?? (() => {})
        }
      }
      const reply = await raw<R>(...call)
      held = !reply.ok && reply.error.code === staged.RUNTIME_RPC_REPLY_IN_PARTS_CODE
      return reply
    }
    try {
      const response = await sendSharedControlRequestInParts<T>(
        refusal,
        limited,
        guard,
        policy,
        ...args
      )
      held &&= !response.ok
      return response
    } finally {
      waiting.abort()
      active.delete(done.promise)
      done.resolve()
      const release = await permit?.catch(() => undefined)
      if (release && held) {
        // An abandoned handle can outlive the request. Let older readers finish before reusing its slot.
        void Promise.all(active).then(release)
      } else {
        release?.()
      }
    }
  }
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
    desktopDedicatedCapabilitiesForMethod(method),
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
            BASE_CAPS
          ),
        policy
      )
    : response
}
