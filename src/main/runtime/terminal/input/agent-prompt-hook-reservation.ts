export type AgentPromptRequestBaseline = {
  generation: number
  requestId: string
  baselineWorkingSequence: number
  baselineExplicitWorkingStartedAt: number | null
}

export type RegisteredRequest = AgentPromptRequestBaseline & {
  promptHash?: string
  hookStart?: number
  uniqueMatch?: boolean
}

export type HookStart = {
  generation: number
  at: number
  currentTitle?: number
  owner?: RegisteredRequest
  paired?: boolean
  promptHash?: string
}

export function reserveHookStart(
  requests: RegisteredRequest[],
  start: HookStart,
  claims?: TurnStartClaim[]
): void {
  if (start.paired) {
    return
  }
  const eligible = requests.filter(
    (request) =>
      request.generation === start.generation &&
      start.at > (request.baselineExplicitWorkingStartedAt ?? 0) &&
      request.hookStart === undefined
  )
  const matches = start.promptHash
    ? eligible.filter((request) => request.promptHash === start.promptHash)
    : []
  const owner = matches[0]
  // A title can settle a different send before the hook identifies this turn.
  const title = claims?.find(
    (claim) =>
      claim.generation === start.generation &&
      claim.awaitingHook &&
      (start.currentTitle === undefined || start.currentTitle === claim.value) &&
      (!owner || claim.value > owner.baselineWorkingSequence)
  )
  if (title) {
    title.awaitingHook = false
    start.paired = true
    if (
      owner &&
      requests.some(
        (request) =>
          request.generation === start.generation && request.requestId === title.requestId
      )
    ) {
      title.requestId = owner.requestId
      owner.hookStart = start.at
    }
    return
  }
  if (!owner) {
    return
  }
  owner.hookStart = start.at
  owner.uniqueMatch = matches.length === 1 && eligible.every((request) => request.promptHash)
  start.owner = owner
}

export type TurnStartClaim = {
  generation: number
  kind: 'hook' | 'lifecycle'
  /** Hook turn-start timestamp, or the lifecycle working sequence the turn was attributed to. */
  value: number
  requestId: string
  awaitingHook?: boolean
}
