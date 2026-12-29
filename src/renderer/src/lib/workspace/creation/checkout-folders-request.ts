import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { CreateSparseCheckoutRequest } from '#shared/worktree/create-types'
import { createListenerSet } from '#shared/collections/listener-set'

/** A worktree create to run again once the user has picked what it checks out. */
export type CheckoutFoldersRequest = {
  name: string
  baseBranch?: string
  prompt?: string
  repoId: string
  hostId: ExecutionHostId
  sparseCheckout?: CreateSparseCheckoutRequest
  onCreate: (sparseCheckout: CreateSparseCheckoutRequest | undefined) => void
}

let current: CheckoutFoldersRequest | null = null
const listeners = createListenerSet()

export function setCheckoutFoldersRequest(request: CheckoutFoldersRequest | null): void {
  current = request
  listeners.notify()
}

export function getCheckoutFoldersRequest(): CheckoutFoldersRequest | null {
  return current
}

export const subscribeCheckoutFoldersRequest = listeners.subscribe
