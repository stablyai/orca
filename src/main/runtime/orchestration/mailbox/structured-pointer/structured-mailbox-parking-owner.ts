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

export function createMailboxParkingOwner(input: {
  owned: (mailboxHandle: string, sessionId: string) => boolean
  park: (
    mailboxHandle: string,
    sessionId: string,
    reservedTypes: ReadonlySet<string> | undefined,
    runningAgentOnly: boolean
  ) => void
  endBurst: (mailboxHandle: string) => void
  unpark: (mailboxHandle: string) => void
  redeliver: (mailboxHandle: string) => void
}): (
  mailboxHandle: string,
  sessionId: string,
  reservedTypes: ReadonlySet<string> | undefined,
  runningAgentOnly?: boolean
) => void {
  return (mailboxHandle, sessionId, reservedTypes, runningAgentOnly = false) =>
    parkMailboxIfStillOwned({
      mailboxHandle,
      sessionId,
      reservedTypes,
      runningAgentOnly,
      owned: () => input.owned(mailboxHandle, sessionId),
      park: (types, runningOnly) => input.park(mailboxHandle, sessionId, types, runningOnly),
      endBurst: () => input.endBurst(mailboxHandle),
      unpark: () => input.unpark(mailboxHandle),
      redeliver: () => input.redeliver(mailboxHandle)
    })
}
