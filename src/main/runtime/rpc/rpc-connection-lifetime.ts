/** Request cancellation plus a retainer so a handler's work can outlive its request but not its socket. */
export type RpcConnectionLifetimeContext = {
  // Release long-poll handlers immediately when the client disconnects.
  signal?: AbortSignal
  retainConnectionLifetime?: () => { signal: AbortSignal; dispose: () => void }
}
