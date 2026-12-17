import { waitForPromiseWithSignal } from '../../../../src/shared/concurrency/abort-signal-reason'
import type { NativeInputWrite } from '../input-delivery/mobile-terminal-input-owner'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import {
  SECRET_KEY_VERB,
  type SecretKeyRequest,
  secretKeyResult
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-secret-keys'

let bridge: BridgeRpcClient | undefined

export function installSecretKeyBridge(client: BridgeRpcClient): void {
  bridge = client
}

async function request(params: SecretKeyRequest) {
  if (!bridge?.getShellSession()?.grants.native.includes(SECRET_KEY_VERB)) {
    throw Object.assign(new Error('Secret keys unavailable'), { code: 'ERR_AUTH_UNAVAILABLE' })
  }
  const reply = await bridge.callNativeVerb(SECRET_KEY_VERB, params)
  const result = secretKeyResult.parse(reply.result)
  if (!result.ok) {
    throw Object.assign(new Error('Secret key request failed'), { code: result.code })
  }
  return result
}

export const OrcaSecretKeys = {
  canAuthenticate: () => request({ action: 'available' }).then((result) => result.ok),
  storeSecret: (id: string, value: string, label: string) =>
    request({ action: 'store', id, value, label }),
  deleteSecret: (id: string) => request({ action: 'delete', id })
}

export async function sendPageSecret(
  id: string,
  terminal: string,
  executionHost: `runtime:${string}` | null,
  prepare: () => Promise<boolean>,
  stillCurrent: () => boolean,
  selection: AbortSignal,
  enqueue: (nativeWrite: NativeInputWrite) => Promise<boolean>
): Promise<boolean> {
  const { ticket } = await request({ action: 'authorize', id, terminal, executionHost })
  if (ticket === undefined) {
    return false
  }
  const cancel = () => {
    // The native ticket also expires if the document has already gone away.
    void request({ action: 'cancel', ticket }).catch(() => {})
  }
  if (selection.aborted) {
    cancel()
    return false
  }
  selection.addEventListener('abort', cancel, { once: true })
  let committing = false
  try {
    if (!(await prepare()) || selection.aborted) {
      return false
    }
    let validationError: unknown
    const sent = await enqueue(async (queueCurrent) => {
      if (selection.aborted || !stillCurrent()) {
        return false
      }
      try {
        await waitForPromiseWithSignal(request({ action: 'validate', ticket }), selection)
        if (selection.aborted || !stillCurrent() || !queueCurrent()) {
          return false
        }
        committing = true
        await request({ action: 'commit', ticket })
        return true
      } catch (error) {
        if (!committing && selection.aborted) {
          return false
        }
        if (error instanceof Error && 'code' in error && error.code === 'ERR_AUTH_CANCELLED') {
          return false
        }
        if (committing) {
          throw error
        }
        // Validation has written nothing, so release the queue even when the bridge refuses it.
        validationError = error
        return false
      }
    })
    if (validationError) {
      throw validationError
    }
    return sent
  } finally {
    selection.removeEventListener('abort', cancel)
    if (!committing && !selection.aborted) {
      cancel()
    }
  }
}
