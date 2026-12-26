import type { AppState } from '../types'
export type LocalRepoCatalogFetchOutcome =
  | { status: 'fulfilled' }
  | { status: 'rejected'; reason: unknown }

export const latestLocalRepoCatalogFetchByStore = new WeakMap<
  () => AppState,
  Promise<LocalRepoCatalogFetchOutcome>
>()

export const latestAllHostRepoCatalogGenerationByStore = new WeakMap<() => AppState, number>()

export function startLocalRepoCatalogFetch(
  get: () => AppState
): (outcome: LocalRepoCatalogFetchOutcome) => void {
  let settle: (outcome: LocalRepoCatalogFetchOutcome) => void = () => undefined
  const settlement = new Promise<LocalRepoCatalogFetchOutcome>((resolve) => {
    settle = resolve
  })
  latestLocalRepoCatalogFetchByStore.set(get, settlement)
  return settle
}

const pendingRuntimeRepoCatalogsByStore = new WeakMap<() => AppState, Map<string, Promise<void>>>()

export function startRuntimeRepoCatalogFetch(
  get: () => AppState,
  environmentId: string
): () => void {
  const pending = pendingRuntimeRepoCatalogsByStore.get(get) ?? new Map<string, Promise<void>>()
  pendingRuntimeRepoCatalogsByStore.set(get, pending)
  const publication = Promise.withResolvers<void>()
  pending.set(environmentId, publication.promise)
  return () => {
    publication.resolve()
    if (pending.get(environmentId) === publication.promise) {
      pending.delete(environmentId)
    }
  }
}

/** Resolves once the server's newest repo read has published or failed; undefined when none is running. */
export function pendingRuntimeRepoCatalogFetch(
  get: () => AppState,
  environmentId: string
): Promise<void> | undefined {
  return pendingRuntimeRepoCatalogsByStore.get(get)?.get(environmentId)
}

export async function awaitLatestLocalRepoCatalogFetch(get: () => AppState): Promise<void> {
  while (true) {
    const pending = latestLocalRepoCatalogFetchByStore.get(get)
    if (!pending) {
      return
    }
    const outcome = await pending
    if (latestLocalRepoCatalogFetchByStore.get(get) === pending) {
      if (outcome.status === 'rejected') {
        throw outcome.reason
      }
      return
    }
  }
}
