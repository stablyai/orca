const INVITE_LIFETIME_MS = 5 * 60 * 1000

export function pairingRelay() {
  return {
    v: 1 as const,
    directorUrl: 'https://director.example',
    cellUrl: 'https://cell.example',
    assignmentEpoch: 1,
    relayHostId: 'relay-host-0001x',
    e2eeFraming: 2 as const,
    inviteToken: 'invite000000000000000000000000000000000001x',
    inviteExpiresAt: Date.now() + INVITE_LIFETIME_MS
  }
}
