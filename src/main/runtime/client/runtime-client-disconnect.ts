export function isClientDisconnectedError(error: unknown): boolean {
  return error instanceof Error && error.message === 'client_disconnected'
}

export function assertClientConnected(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('client_disconnected')
  }
}
