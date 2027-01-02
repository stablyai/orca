import type { RuntimeRpcFailure } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'

// Their replies hold another browser's sign-ins. Main asks for them itself and gives windows counts.
const MAIN_ONLY_HOST_METHODS: ReadonlySet<string> = new Set(['browser.profileReadSourceCookies'])

/** The answer to a window that asks a paired host for one of them; null for any other method. */
export function refusedWindowCall(method: string): RuntimeRpcFailure | null {
  return MAIN_ONLY_HOST_METHODS.has(method)
    ? {
        id: method,
        ok: false,
        error: { code: 'forbidden', message: `A window can't ask a server for ${method}.` }
      }
    : null
}
