import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeStatusStoreState } from './runtime-status-types'

type Listed = readonly PublicKnownRuntimeEnvironment[]
type RuntimeStatusStoreGetter = () => RuntimeStatusStoreState

/**
 * Orders saved-server lists by when they were requested: a list answered after a later-requested
 * one has published is older news (it may predate a removal or re-pair) and must not replace it.
 * A list of unknown origin counts as the newest, as every list did before.
 */
export function createRuntimeEnvironmentListOrder(
  list: () => Promise<PublicKnownRuntimeEnvironment[]>
) {
  let requested = 0
  let published = 0
  const requestedAt = new WeakMap<Listed, number>()
  return {
    async list(): Promise<PublicKnownRuntimeEnvironment[]> {
      requested += 1
      const ticket = requested
      // Fresh array identity per request so two calls can never collide in requestedAt.
      const listed = [...(await list())]
      requestedAt.set(listed, ticket)
      return listed
    },
    /** Whether this list may publish; admitting it retires every list requested before it. */
    admit(listed: Listed): boolean {
      let ticket = requestedAt.get(listed)
      if (ticket === undefined) {
        requested += 1
        ticket = requested
      }
      if (ticket < published) {
        return false
      }
      published = ticket
      return true
    }
  }
}

const listOrders = new WeakMap<
  RuntimeStatusStoreGetter,
  ReturnType<typeof createRuntimeEnvironmentListOrder>
>()

/** The list order for one store, keyed by its getter. */
export function runtimeEnvironmentListOrderFor(
  store: RuntimeStatusStoreGetter
): ReturnType<typeof createRuntimeEnvironmentListOrder> {
  let order = listOrders.get(store)
  if (!order) {
    order = createRuntimeEnvironmentListOrder(() => window.api.runtimeEnvironments.list())
    listOrders.set(store, order)
  }
  return order
}
