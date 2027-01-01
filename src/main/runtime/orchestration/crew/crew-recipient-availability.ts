import type { CrewHostDerivation } from './crew-host-derivation'
import type { Party } from './crew-parties'
import type { CrewReadDependencies } from './crew-read-dependencies'
import type { CrewRecipientTerminal } from './crew-recipient-inputs'
import type { CrewRecipientKey } from './crew-recipient-worker-facts'

export type CrewActionCandidate = { party: Party; preferred: string | undefined }

type RecipientInputs = NonNullable<CrewHostDerivation['recipientInputs']>
type Caller = NonNullable<ReturnType<RecipientInputs['prepare']>>
type CandidateKeys = ReadonlyMap<CrewActionCandidate, CrewRecipientKey>

/** Current-self decisions never enter retained parties or owner facts. */
export function crewRecipientAvailability(
  host: CrewHostDerivation,
  self: Party,
  candidates: CrewActionCandidate[],
  deps: CrewReadDependencies,
  admitted: (address: string) => boolean,
  attached = false
) {
  const result = new Map<CrewActionCandidate, string>()
  if (!candidates.length) {
    return result
  }
  if (attached) {
    for (const candidate of candidates) {
      if (candidate.preferred && admitted(candidate.preferred)) {
        result.set(candidate, candidate.preferred)
      }
    }
    return result
  }
  const inputs = host.recipientInputs
  if (!inputs) {
    throw new Error('Crew recipient inputs are unavailable')
  }
  const terminal: CrewRecipientTerminal = {
    livePane: (handle) => deps.livePaneForHandle?.(handle) ?? null,
    process: (handle) => deps.processForHandle?.(handle) ?? null
  }
  const keys = new Map(
    candidates.map((candidate) => [candidate, recipientKey(candidate.party, terminal)])
  )
  const caller = prepareCaller(inputs, self, candidates, keys, deps)
  const explicit = candidates.filter(
    (candidate) => namesDispatchOrRun(candidate.preferred) && admitted(candidate.preferred)
  )
  const qualify = callerQualification(inputs, caller, deps)
  const nested = inputs.prepareExplicit(
    explicit.flatMap((candidate) => (candidate.preferred ? [candidate.preferred] : [])),
    terminal
  )
  const explicitCandidates = new Set(explicit)
  const byAddress = candidates.filter((candidate) => {
    const preferred = candidate.preferred
    if (preferred && explicitCandidates.has(candidate)) {
      if (inputs.explicit(preferred, caller, nested, qualify)) {
        result.set(candidate, preferred)
        return false
      }
      // A Run names a semantic mailbox; federation refusal is not a local-route invitation.
      if (
        preferred.startsWith('run:') ||
        inputs.explicitDispatch(preferred.slice(9))?.protocol_version != null
      ) {
        return false
      }
    }
    return isAddressable(keys.get(candidate)!) && admitted(candidate.party.address)
  })
  if (byAddress.length) {
    addAddressRoutes(inputs, caller, byAddress, keys, terminal, result)
  }
  return result
}

const namesDispatchOrRun = (address: string | undefined): address is string =>
  Boolean(address && (address.startsWith('dispatch:') || address.startsWith('run:')))

const isAddressable = (key: CrewRecipientKey): boolean =>
  Boolean(key.orcaSessionId || key.terminalHandle)

function recipientKey(party: Party, terminal: CrewRecipientTerminal): CrewRecipientKey {
  const terminalHandle =
    party.terminalHandle ?? (party.address.startsWith('term_') ? party.address : null)
  return {
    ...party,
    terminalHandle,
    paneKey: party.orcaSessionId ? null : terminalHandle ? terminal.livePane(terminalHandle) : null
  }
}

/** Reads the facts of the caller and of everyone not named by a Dispatch or Run. */
function prepareCaller(
  inputs: RecipientInputs,
  self: Party,
  candidates: CrewActionCandidate[],
  keys: CandidateKeys,
  deps: CrewReadDependencies
): Caller {
  const caller = inputs.prepare(
    candidates
      .filter((candidate) => !namesDispatchOrRun(candidate.preferred))
      .map((candidate) => keys.get(candidate)!)
      .filter(isAddressable),
    {
      address: self.address,
      terminalHandle: self.terminalHandle ?? (self.orcaSessionId ? null : self.address),
      orcaSessionId: self.orcaSessionId,
      paneKey: self.orcaSessionId
        ? null
        : (deps.callerPaneForHandle ?? deps.paneForHandle)(self.terminalHandle ?? self.address)
    }
  )
  if (!caller) {
    throw new Error('Crew caller identity is unavailable')
  }
  return caller
}

function callerQualification(inputs: RecipientInputs, caller: Caller, deps: CrewReadDependencies) {
  return inputs.qualification(
    caller,
    () => {
      if (!caller.terminalHandle && caller.orcaSessionId) {
        return { kind: 'session', orcaSessionId: caller.orcaSessionId }
      }
      const projection = (deps.openIdentityRead?.() ?? deps).callerProjection
      if (!projection || !caller.terminalHandle) {
        throw new Error('Crew attested caller is unavailable')
      }
      const captured = projection(caller.terminalHandle)
      return captured.kind === 'terminal' && caller.orcaSessionId
        ? { ...captured, orcaSessionId: caller.orcaSessionId }
        : captured
    },
    () => {
      if (!deps.maxDepth) {
        throw new Error('Crew depth setting is unavailable')
      }
      return deps.maxDepth()
    }
  )
}

/** Adds everyone the caller's own Run can reach at their public address. */
function addAddressRoutes(
  inputs: RecipientInputs,
  caller: Caller,
  candidates: CrewActionCandidate[],
  keys: CandidateKeys,
  terminal: CrewRecipientTerminal,
  result: Map<CrewActionCandidate, string>
): void {
  const sender = inputs.senderRun(caller)
  if (sender.kind === 'unknown') {
    throw new Error('Crew caller inputs are incomplete')
  }
  if (sender.kind !== 'ready') {
    return
  }
  const publicKeys = candidates.map((candidate) => keys.get(candidate)!)
  inputs.prepare(publicKeys)
  const available = inputs.finish(publicKeys, sender.id, terminal)
  for (const candidate of candidates) {
    const supported = available(keys.get(candidate)!)
    if (supported === undefined) {
      // A recorded worker with no current identity is an authoritative refusal.
      const id = candidate.party.orcaSessionId
      if (id && inputs.identityCovered(id) && !inputs.keyFor(id)) {
        continue
      }
      throw new Error('Crew recipient acquisition is incomplete')
    }
    if (supported) {
      result.set(candidate, candidate.party.address)
    }
  }
}
