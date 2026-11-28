// The one outbound boundary of a teammate's calls: their own workspace (a person key) goes out as
// the Home it is in (`toWireWorkspaceId`), wherever an answer names it, so no handler maps its own.
// A terminal's id keeps the key it was minted with: it is an id, not a workspace.
import type { RpcMethod, RpcStreamingMethod } from '../../runtime/rpc/core'
import { isStreamingMethod } from '../../runtime/rpc/core'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'
import { isPersonWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { PTY_SESSION_ID_SEPARATOR } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'

const isWorkspaceKey = (value: string): boolean =>
  isPersonWorkspaceKey(value) && !value.includes(PTY_SESSION_ID_SEPARATOR)

/** `value` with every person key it holds as its Home; unchanged parts are kept, not copied. */
export function toWireWorkspaces(value: unknown): unknown {
  if (typeof value === 'string') {
    return isWorkspaceKey(value) ? toWireWorkspaceId(value) : value
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const wired = toWireWorkspaces(item)
      changed ||= wired !== item
      return wired
    })
    return changed ? next : value
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return value
  }
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    const wiredKey = isWorkspaceKey(key) ? toWireWorkspaceId(key) : key
    const wired = toWireWorkspaces(item)
    changed ||= wired !== item || wiredKey !== key
    next[wiredKey] = wired
  }
  return changed ? next : value
}

/** A teammate's admitted method, its answers (or streamed frames) through `toWireWorkspaces`. */
export function withWireWorkspaces<M extends RpcMethod | RpcStreamingMethod>(method: M): M {
  if (isStreamingMethod(method)) {
    const handler: RpcStreamingMethod['handler'] = (params, context, emit) =>
      method.handler(params, context, (result) => emit(toWireWorkspaces(result)))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handler is replaced, with one of the same signature.
    return { ...method, handler } as M
  }
  const handler: RpcMethod['handler'] = async (params, context) =>
    toWireWorkspaces(await method.handler(params, context))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handler is replaced, with one of the same signature.
  return { ...method, handler } as M
}
