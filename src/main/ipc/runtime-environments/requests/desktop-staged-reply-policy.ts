import type { SharedControlRequestHandler } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES as BASE_CAPS } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import {
  readStagedReplyWithBudget,
  sendSharedControlRequestInParts,
  type StagedReplyOutcome
} from '../../../../shared/remote-runtime/requests/runtime-rpc-staged-reply-adapter'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import * as staged from '../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { recordRemoteOutcome } from '../../../telemetry/remote-outcome-rollup'
import { sendRemoteRuntimeRequestAbortable } from './runtime-environment-abortable-requests'

const METHODS: ReadonlySet<string> = new Set(['bots.items.owner.show', 'bots.items.owner.list'])
const DEDICATED_CAPS: readonly RuntimeCapability[] = [
  ...BASE_CAPS,
  staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
]
const recordOutcome = (o: StagedReplyOutcome): void =>
  void recordRemoteOutcome(`bot_item_staged_reply_${o}`)

export const desktopDedicatedCapabilitiesForMethod = (m: string): readonly RuntimeCapability[] =>
  METHODS.has(m) ? DEDICATED_CAPS : BASE_CAPS

export const handleDesktopSharedControlRequest: SharedControlRequestHandler = (raw, guard, ...a) =>
  !METHODS.has(a[0]) || a[5]?.binaryChannel !== undefined
    ? raw(...a)
    : sendSharedControlRequestInParts(raw, guard, recordOutcome, ...a)

export const readDesktopDedicatedStagedReply = <TResult>(
  conn: PairedRuntimeConnection,
  method: string,
  deadline: number,
  signal: AbortSignal | undefined,
  response: RuntimeRpcResponse<TResult>
): Promise<RuntimeRpcResponse<TResult>> =>
  METHODS.has(method)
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
        recordOutcome
      )
    : Promise.resolve(response)

export async function sendDesktopOneShotRequest(
  ...args: Parameters<typeof sendRemoteRuntimeRequestAbortable>
): Promise<RuntimeRpcResponse<unknown>> {
  const [conn, method, params, timeoutMs, env, signal, , prep, guard, respMs] = args
  const deadline = performance.now() + (respMs ?? timeoutMs)
  const res = await sendRemoteRuntimeRequestAbortable(
    conn,
    method,
    params,
    timeoutMs,
    env,
    signal,
    desktopDedicatedCapabilitiesForMethod(method),
    prep,
    guard,
    respMs
  )
  return readDesktopDedicatedStagedReply(conn, method, deadline, signal, res)
}
