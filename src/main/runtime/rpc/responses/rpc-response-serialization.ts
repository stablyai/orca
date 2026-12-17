import type { RpcResponse } from '../core'

const CACHEABLE_RESULT = Symbol('orca.cacheableRpcResult')
const serializedResults = new WeakMap<object, string>()

/** Marks a result immutable; the transport may reuse its serialization while the object identity is reused. */
export function markCacheableRpcResult<T>(result: T): T {
  if (typeof result === 'object' && result !== null) {
    Object.defineProperty(result, CACHEABLE_RESULT, { value: true })
  }
  return result
}

function cachedResultSerialization(result: unknown): string | null {
  if (typeof result !== 'object' || result === null || !(CACHEABLE_RESULT in result)) {
    return null
  }
  let serialized = serializedResults.get(result)
  if (serialized === undefined) {
    serialized = JSON.stringify(result)
    serializedResults.set(result, serialized)
  }
  return serialized
}

/** Byte-identical to JSON.stringify(response), with reuse only for explicitly immutable result objects. */
export function stringifyRpcResponse(response: RpcResponse): string {
  if (response.ok !== true) {
    return JSON.stringify(response)
  }
  const result = cachedResultSerialization(response.result)
  if (result === null) {
    return JSON.stringify(response)
  }
  const prefix = `{"id":${JSON.stringify(response.id)},"ok":true,"result":${result}`
  if (response._meta === undefined) {
    return `${prefix}}`
  }
  return `${prefix},"_meta":${JSON.stringify(response._meta)}}`
}
