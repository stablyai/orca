export type ConnectStartOptions = {
  /** Where the browser comes back on this computer; null ends the trip at orca://<source>/link. */
  loopback: { port: number; nonce: string } | null
  switchAccount: boolean
}

/** What every trip's start says of its return; the contract's schema checks it before it is sent. */
export function connectStartFields({ loopback, switchAccount }: ConnectStartOptions) {
  return {
    v: 1,
    ...(loopback ? { loopbackPort: loopback.port, loopbackNonce: loopback.nonce } : {}),
    ...(switchAccount ? { switchAccount: true } : {})
  }
}
