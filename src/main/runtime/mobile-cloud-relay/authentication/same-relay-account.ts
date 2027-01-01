// Without imports: the command line tool's type check reaches the files that use it.

/** Whether two keys are one account and profile: Relay keeps devices by these, whatever team is active. */
export function sameRelayAccount(a: string, b: string): boolean {
  return relayAccountOf(a) === relayAccountOf(b)
}

function relayAccountOf(identityKey: string): string {
  return identityKey.slice(0, identityKey.lastIndexOf('\0') + 1) || identityKey
}
