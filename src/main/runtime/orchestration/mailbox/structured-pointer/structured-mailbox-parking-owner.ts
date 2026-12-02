export function parkMailboxIfStillOwned(input: {
  mailboxHandle: string
  sessionId: string
  reservedTypes: ReadonlySet<string> | undefined
  runningAgentOnly: boolean
  owned: () => boolean
  park: (reservedTypes: ReadonlySet<string> | undefined, runningAgentOnly: boolean) => void
  endBurst: () => void
  unpark: () => void
  redeliver: () => void
}): void {
  if (input.owned()) {
    input.park(input.reservedTypes, input.runningAgentOnly)
    return
  }
  input.endBurst()
  input.unpark()
  input.redeliver()
}
