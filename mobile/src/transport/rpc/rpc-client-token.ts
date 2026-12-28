// Weakly identify clients so retired connections and their caches can be GC'd and ids never collide across hosts.
const clientTokens = new WeakMap<object, number>()
let nextClientToken = 0

export function clientToken(client: object): number {
  const existing = clientTokens.get(client)
  if (existing !== undefined) {
    return existing
  }
  nextClientToken += 1
  clientTokens.set(client, nextClientToken)
  return nextClientToken
}
