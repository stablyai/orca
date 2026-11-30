import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import type { CrewRelevance } from './crew-changes'
import type { createCrewPartyRegistry } from './crew-parties'
import type { CrewIdentityRead, CrewReadDependencies } from './crew-read-dependencies'

type Resolver = 'handleForPane' | 'liveHandle' | 'processForHandle'
type Fact = Readonly<{ resolver: Resolver; key: string; value: string | boolean | null }>
type FactIndex = Map<string, Set<Fact>>

function indexFacts(index: FactIndex, key: string | null | undefined, facts: Set<Fact>): void {
  if (!key || facts.size === 0) {
    return
  }
  const existing = index.get(key)
  if (existing) {
    for (const fact of facts) {
      existing.add(fact)
    }
  } else {
    index.set(key, new Set(facts))
  }
}

export function captureCrewGraphIdentity(
  identity: CrewIdentityRead,
  resolveParty: ReturnType<typeof createCrewPartyRegistry>['party']
) {
  const byParty: FactIndex = new Map()
  const byLeaf: FactIndex = new Map()
  const resolved: Record<Resolver, Map<string, Fact>> = {
    handleForPane: new Map(),
    liveHandle: new Map(),
    processForHandle: new Map()
  }
  const consumed = new Set<Fact>()
  const capture =
    <T extends string | boolean | null>(resolver: Resolver, read: (key: string) => T) =>
    (key: string): T => {
      const value = read(key)
      const known = resolved[resolver].get(key)
      const fact = known && known.value === value ? known : { resolver, key, value }
      resolved[resolver].set(key, fact)
      consumed.add(fact)
      return value
    }
  const read: CrewIdentityRead = {
    ...identity,
    handleForPane: capture('handleForPane', (pane) => identity.handleForPane(pane)),
    liveHandle: capture('liveHandle', (handle) => identity.liveHandle(handle)),
    processForHandle: capture(
      'processForHandle',
      (handle) => identity.processForHandle?.(handle) ?? null
    )
  }
  const recordParty = (
    session: string | null,
    handle: string | null,
    pane: string | null,
    fallback?: string,
    process?: string | null
  ) => {
    consumed.clear()
    const party = resolveParty(session, handle, pane, fallback, process, read)
    for (const key of [
      session,
      handle,
      pane,
      fallback,
      party?.address,
      party?.orcaSessionId,
      party?.terminalHandle,
      party?.paneKey
    ]) {
      indexFacts(byParty, key, consumed)
    }
    for (const key of [pane, party?.paneKey]) {
      if (key) {
        indexFacts(byLeaf, parsePaneKey(key)?.leafId, consumed)
      }
    }
    return party
  }
  return { recordParty, facts: { byParty, byLeaf } }
}

export type CrewGraphIdentity = ReturnType<typeof captureCrewGraphIdentity>['facts']

export function readMovedCrewGraphIdentity(
  graph: CrewGraphIdentity,
  shown: CrewRelevance,
  address: string,
  deps: CrewReadDependencies
) {
  const identity = deps.openIdentityRead?.(true) ?? deps
  const selfHandle = parseOrcaSessionAddress(address) ? null : address
  return crewGraphIdentityMoved(graph, shown, address, selfHandle, identity)
    ? { deps, identity }
    : undefined
}

function crewGraphIdentityMoved(
  graph: CrewGraphIdentity,
  shown: CrewRelevance,
  address: string,
  selfHandle: string | null,
  fresh: CrewIdentityRead
): boolean {
  const compared = new Set<Fact>()
  const changed = (facts?: ReadonlySet<Fact>) =>
    facts?.values().some((fact) => {
      if (compared.has(fact)) {
        return false
      }
      compared.add(fact)
      return (fresh[fact.resolver]?.(fact.key) ?? null) !== fact.value
    }) ?? false
  const requestedPane = selfHandle && fresh.paneForHandle(selfHandle)
  const requestedFacts = [graph.byParty.get(address)]
  if (requestedPane) {
    requestedFacts.push(
      graph.byParty.get(requestedPane),
      graph.byLeaf.get(parsePaneKey(requestedPane)?.leafId ?? '')
    )
  }
  if (requestedFacts.some(changed)) {
    return true
  }
  for (const keys of [shown.sessions, shown.handles, shown.panes, shown.runs]) {
    for (const key of keys) {
      if (changed(graph.byParty.get(key))) {
        return true
      }
    }
  }
  for (const leaf of shown.leaves) {
    if (changed(graph.byLeaf.get(leaf))) {
      return true
    }
  }
  for (const id of shown.dispatches) {
    if (changed(graph.byParty.get(`dispatch:${id}`))) {
      return true
    }
  }
  return (
    selfHandle !== null &&
    !shown.selfTerminalHandle &&
    !requestedFacts.some(Boolean) &&
    fresh.liveHandle(selfHandle)
  )
}
