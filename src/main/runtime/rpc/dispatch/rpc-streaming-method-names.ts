import { eraseRpcMethods, isStreamingMethod, type RpcAnyMethodDeclaration } from '../core'
import type { RpcMethodSource } from './rpc-method-source'

export type StreamingMethodNames = () => ReadonlySet<string> | Promise<ReadonlySet<string>>

/**
 * The streaming methods' names, by declaration, so every subscription, current or future, is
 * classified the same way. A lazy method table is read once it is needed (its import is shared with
 * the dispatcher's); a failed load counts no method as streaming and is retried on the next call.
 */
export function streamingMethodNamesOf(methods: RpcMethodSource): StreamingMethodNames {
  let names: ReadonlySet<string> | null = null
  const collect = (declarations: readonly RpcAnyMethodDeclaration[]): ReadonlySet<string> =>
    (names = new Set(
      eraseRpcMethods(declarations)
        .filter(isStreamingMethod)
        .map((method) => method.name)
    ))
  if (typeof methods !== 'function') {
    collect(methods)
  }
  return () => {
    if (names) {
      return names
    }
    if (typeof methods !== 'function') {
      return collect(methods)
    }
    return methods().then(collect, () => new Set<string>())
  }
}
