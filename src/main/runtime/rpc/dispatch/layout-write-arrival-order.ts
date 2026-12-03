// Layout writes are admitted in the order they arrived: a window's close sent after its create must
// not apply first because the create's method group was still loading. Only admission is ordered;
// nothing waits on another request's handler, so a write that issues a nested write cannot stall.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { RpcMethod, RpcStreamingMethod } from '../core'
import type { LazyRpcMethodLoader } from '../lazy-rpc-method-group'

type Method = RpcMethod | RpcStreamingMethod

function answersLayoutWrite(method: Method | undefined): boolean {
  return (
    method !== undefined && 'answersLayoutWrite' in method && method.answersLayoutWrite === true
  )
}

export class LayoutWriteArrivalOrder {
  private readonly open = new Set<Promise<void>>()

  /**
   * Admits a request once every layout write that arrived before it was admitted. A request whose
   * method is still loading may be a layout write: it holds later ones until its method loads, and
   * until it is admitted when it is one.
   */
  admit<A>(
    loader: LazyRpcMethodLoader,
    methodName: string,
    admitLoaded: () => A | Promise<A>
  ): A | Promise<A> {
    const known = loader.registry.get(methodName)
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || (known && !answersLayoutWrite(known))) {
      const loading = loader.ensureMethodLoaded(methodName)
      return loading ? loading.then(admitLoaded) : admitLoaded()
    }
    const earlier = [...this.open]
    let leave!: () => void
    const own = new Promise<void>((resolve) => {
      leave = resolve
    })
    this.open.add(own)
    void own.then(() => this.open.delete(own))
    try {
      const loading = loader.ensureMethodLoaded(methodName)
      const loaded = (): A | Promise<A> => {
        // Not a layout write after all: later writes need not wait for its admission.
        if (!answersLayoutWrite(loader.registry.get(methodName))) {
          leave()
        }
        return admitLoaded()
      }
      if (earlier.length === 0 && !loading) {
        const admitted = admitLoaded()
        if (!(admitted instanceof Promise)) {
          leave()
          return admitted
        }
        return admitted.finally(leave)
      }
      const turn = Promise.all(earlier)
      return (loading ? Promise.all([turn, loading]) : turn).then(loaded).finally(leave)
    } catch (error) {
      leave()
      throw error
    }
  }
}
