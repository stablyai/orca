import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'

/** The host or this desktop no longer serves a paired computer: its terminals must not retry. */
export class RelayedAccessRefusal extends RemoteRuntimeClientError {
  constructor(message: string) {
    super('remote_runtime_unavailable', message)
  }
}

/** Terminals only: other calls read `forbidden` as a phone-scope pairing. */
export function relayRefusalCode(error: RemoteRuntimeClientError, method?: string): string {
  return error instanceof RelayedAccessRefusal && method === 'terminal.multiplex'
    ? 'forbidden'
    : error.code
}
