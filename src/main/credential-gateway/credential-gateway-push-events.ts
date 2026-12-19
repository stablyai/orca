/** A worker's push that the forge took, as the credential gateway saw it: the strongest "workspace advanced" signal. */
export type GatewayPush = {
  forge: string
  /** owner/repo (GitLab: group/subgroup/repo), without .git. */
  repo: string
  branch: string
  /** The commit the branch points at on the forge now. */
  head: string
  /** The Dispatch the pushing launch works for; null when it was started without one. */
  dispatchId: string | null
}

type GatewayPushListener = (push: GatewayPush) => void

const listeners = new Set<GatewayPushListener>()

/** Called after every push the forge accepted; returns the unsubscribe. A throwing listener never
 *  affects the push or the other listeners. */
export function onGatewayPush(listener: GatewayPushListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitGatewayPush(push: GatewayPush): void {
  for (const listener of listeners) {
    try {
      listener(push)
    } catch {
      console.warn('[credential-gateway] a push listener failed')
    }
  }
}
