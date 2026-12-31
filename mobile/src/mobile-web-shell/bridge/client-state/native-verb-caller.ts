import type { RpcSuccess } from '../../../transport/rpc/rpc-wire-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isBridgeNativeMethod } from '../native-capabilities/bridge-native-verbs'
import { BridgeClientNotNativeVerbError } from './bridge-client-errors'

/** A page's own way to ask the shell for something; it never reaches a desktop. */
export const nativeVerbCaller =
  (send: RpcClient['sendRequest']) =>
  async (verb: string, params?: unknown, signal?: AbortSignal): Promise<RpcSuccess> => {
    // Validate the typed verb at runtime too; widened callers must not turn this into an untracked raw desktop RPC port.
    if (!isBridgeNativeMethod(verb)) {
      throw new BridgeClientNotNativeVerbError(verb)
    }
    const reply = await send(verb, params, signal ? { signal } : undefined)
    // Native refusals reject as error frames and never forward to desktop, so the return has no RpcFailure arm.
    if (!reply.ok) {
      throw new Error(reply.error.message)
    }
    return reply
  }
