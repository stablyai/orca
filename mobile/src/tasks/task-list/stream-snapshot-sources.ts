import type { QueryClient } from '@tanstack/react-query'

type InFlightStreamSourceEntry = {
  signature: string | undefined
  superseded: boolean
}

type StreamSourceState = {
  recorded: Map<string, string>
  inFlight: Map<string, InFlightStreamSourceEntry>
}

// Records committed and active in-flight hosted repo signatures per live query so reconnects and
// mid-refresh server disconnects catch stale snapshots/reads without leaking removed query hashes.
const streamSourceStates = new WeakMap<QueryClient, StreamSourceState>()

function streamSourceStateOf(queryClient: QueryClient): StreamSourceState {
  let state = streamSourceStates.get(queryClient)
  if (!state) {
    const created: StreamSourceState = {
      recorded: new Map<string, string>(),
      inFlight: new Map<string, InFlightStreamSourceEntry>()
    }
    streamSourceStates.set(queryClient, created)
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'removed') {
        const hash = event.query.queryHash
        created.recorded.delete(hash)
        const active = created.inFlight.get(hash)
        if (active) {
          active.superseded = true
          created.inFlight.delete(hash)
        }
      }
    })
    state = created
  }
  return state
}

export function recordStreamSnapshotSource(
  queryClient: QueryClient,
  queryHash: string,
  sourceSignature: string
): void {
  if (!queryClient.getQueryCache().get(queryHash)) {
    streamSourceStates.get(queryClient)?.recorded.delete(queryHash)
    return
  }
  streamSourceStateOf(queryClient).recorded.set(queryHash, sourceSignature)
}

export function readStreamSnapshotSource(
  queryClient: QueryClient,
  queryHash: string
): string | undefined {
  return streamSourceStates.get(queryClient)?.recorded.get(queryHash)
}

export function clearStreamSnapshotSource(queryClient: QueryClient, queryHash: string): void {
  streamSourceStates.get(queryClient)?.recorded.delete(queryHash)
}

export type InFlightStreamSourceHandle = {
  setSource: (sourceSignature: string) => void
  clear: () => void
}

export function beginStreamInFlightSource(
  queryClient: QueryClient,
  queryHash: string,
  initialSignature?: string
): InFlightStreamSourceHandle {
  const { inFlight } = streamSourceStateOf(queryClient)
  const previous = inFlight.get(queryHash)
  if (previous) {
    previous.superseded = true
  }
  const entry: InFlightStreamSourceEntry = { signature: initialSignature, superseded: false }
  inFlight.set(queryHash, entry)
  let cleared = false
  return {
    setSource: (sourceSignature: string) => {
      if (cleared || entry.superseded) {
        return
      }
      entry.signature = sourceSignature
    },
    clear: () => {
      if (cleared) {
        return
      }
      cleared = true
      entry.superseded = true
      if (inFlight.get(queryHash) === entry) {
        inFlight.delete(queryHash)
      }
    }
  }
}

export function readStreamInFlightSource(
  queryClient: QueryClient,
  queryHash: string
): string | undefined {
  return streamSourceStates.get(queryClient)?.inFlight.get(queryHash)?.signature
}
