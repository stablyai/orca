export type SendIdentity = {
  readonly id: string
  readonly sessionId?: string | null
  readonly kind?: 'terminal' | 'structured'
}

// Never use this page-local lookup key as a wire id or save it in place of the original id.
export function inFlightKey(scope: string, send: SendIdentity): string {
  return JSON.stringify([scope, send.kind, send.sessionId, send.id])
}

export function sendIdentity(send: SendIdentity): string {
  return JSON.stringify([send.kind, send.sessionId, send.id])
}
