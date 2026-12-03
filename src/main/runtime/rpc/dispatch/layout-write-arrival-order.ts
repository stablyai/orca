// Layout writes start in the order they arrived: a window's close sent after its create must not
// apply first because the create's method group was still loading.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { RpcMethod, RpcStreamingMethod } from '../core'
import type { LazyRpcMethodLoader } from '../lazy-rpc-method-group'

export type AdmittedInTurn<A> = A & { turn: LayoutWriteTurn | null }

export type LayoutWriteTurn = {
  /** Settles once every turn that arrived before this one started its write or left. */
  readonly ready: Promise<void> | null
  /** Ends the turn: its write started, or the request turned out to write no layout. Idempotent. */
  leave: () => void
}

export class LayoutWriteArrivalOrder {
  private readonly open = new Set<Promise<void>>()

  /** A turn for a request that writes layout, or may: its method (undefined) is still loading. */
  turnFor(method: RpcMethod | RpcStreamingMethod | undefined): LayoutWriteTurn | null {
    return ORCA_LAYOUT_OWNER_IS_MAIN && (!method || answersLayoutWrite(method))
      ? this.enter()
      : null
  }

  /** Admits a request in its turn: a layout write keeps it until its handler starts; any other
   *  request, and any refused one, leaves it once admitted. Its method group loads meanwhile. */
  admit<A extends { rejected: unknown } | { method: RpcMethod | RpcStreamingMethod }>(
    loader: LazyRpcMethodLoader,
    methodName: string,
    admitLoaded: () => A | Promise<A>
  ): AdmittedInTurn<A> | Promise<AdmittedInTurn<A>> {
    const turn = this.turnFor(loader.registry.get(methodName))
    const inTurn = (admission: A): AdmittedInTurn<A> => {
      if ('rejected' in admission) {
        turn?.leave()
        return { ...admission, turn: null }
      }
      return { ...admission, turn: keptByLayoutWrite(admission.method, turn) }
    }
    const left = (error: unknown): never => {
      turn?.leave()
      throw error
    }
    try {
      const loading = loader.ensureMethodLoaded(methodName)
      const admitted = loading ? loading.then(admitLoaded) : admitLoaded()
      return admitted instanceof Promise ? admitted.then(inTurn, left) : inTurn(admitted)
    } catch (error) {
      return left(error)
    }
  }

  private enter(): LayoutWriteTurn {
    const earlier = [...this.open]
    let leave!: () => void
    const own = new Promise<void>((resolve) => {
      leave = resolve
    })
    this.open.add(own)
    void own.then(() => this.open.delete(own))
    return {
      ready: earlier.length > 0 ? Promise.all(earlier).then(() => undefined) : null,
      leave
    }
  }
}

function answersLayoutWrite(method: RpcMethod | RpcStreamingMethod): boolean {
  return 'answersLayoutWrite' in method && method.answersLayoutWrite === true
}

/** The turn a layout write keeps; any other request leaves its turn at once. */
export function keptByLayoutWrite(
  method: RpcMethod | RpcStreamingMethod,
  turn: LayoutWriteTurn | null
): LayoutWriteTurn | null {
  if (answersLayoutWrite(method)) {
    return turn
  }
  turn?.leave()
  return null
}
