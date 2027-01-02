import { z } from 'zod'
import type { CrewAssignmentRow } from './crew-query'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'
import { maximalCrewClaims } from './crew-claim-reduction'
import { isEquivalentPaneKey } from '../db/pane-key-match'
import type { CrewParentClaim, CrewParentInputs } from './crew-parent-inputs'
import type { createCrewPartyRegistry, Party } from './crew-parties'
import type { CrewReadDependencies } from './crew-read-dependencies'

type Registry = ReturnType<typeof createCrewPartyRegistry>
type CrewParentRelation = {
  parent: Party
  address: string
  key: string
  assignment?: CrewAssignmentRow
}
const claimKey = (row: CrewParentClaim) => JSON.stringify([row.family, row.home, row.id])

function sameWorker(a: CrewParentClaim, b: CrewParentClaim, registry: Registry): boolean {
  if (a.session && b.session) {
    const identity = registry.addressOf(`orca_session_id:${a.session}`)
    return Boolean(identity && identity === registry.addressOf(`orca_session_id:${b.session}`))
  }
  return Boolean(
    a.process &&
    a.process === b.process &&
    (a.host === b.host ||
      ((a.family === 'remote' || b.family === 'remote') &&
        a.endpoint &&
        a.endpoint === b.endpoint)) &&
    a.pane &&
    b.pane &&
    isEquivalentPaneKey(a.pane, b.pane)
  )
}

/** Only retained causal edges order claims; birth, status and metadata clocks cannot do so. */
export function crewParentRelations(
  inputs: CrewParentInputs,
  self: Party,
  registry: Registry,
  deps: CrewReadDependencies
): CrewParentRelation[] {
  const bound = inputs.claims.filter((row) => isClaimOf(self, row, registry, deps))
  const claims = withoutRemoteCopies(bound, inputs.sourceFingerprint, registry)
  const successors = claimSuccessors(claims, inputs.resources, registry)
  const maximalKeys = maximalCrewClaims(claims.map(claimKey), successors)
  const maximal = claims.filter((row) => maximalKeys.has(claimKey(row)))
  const creators = new Map(inputs.creators.map((row) => [row.id, row]))
  const creatorAssignments = new Map(inputs.creatorAssignments.map((row) => [row.id, row]))
  const managers = new Map<string, CrewParentRelation>()
  for (const row of maximal.sort((a, b) => claimKey(a).localeCompare(claimKey(b)))) {
    const relation =
      row.family === 'remote'
        ? remoteManagerOf(row)
        : localManagerOf(row, self, registry, deps.hostKey, creators, creatorAssignments)
    // Of two local claims naming one manager the first counts; a remote claim always names its Run.
    if (relation && (row.family === 'remote' || !managers.has(relation.key))) {
      managers.set(relation.key, relation)
    }
  }
  return [...managers.values()].sort((a, b) => a.key.localeCompare(b.key))
}

/** Whether a claim names this party, by its chat, its terminal or its pane. */
function isClaimOf(
  self: Party,
  row: CrewParentClaim,
  registry: Registry,
  deps: CrewReadDependencies
): boolean {
  if (!row.session && !row.handle && !row.pane) {
    return false
  }
  const currentProcess = self.terminalHandle ? deps.processForHandle?.(self.terminalHandle) : null
  if (currentProcess && row.process && currentProcess !== row.process) {
    return false
  }
  if (row.session) {
    return registry.addressOf(`orca_session_id:${row.session}`) === self.address
  }
  return Boolean(
    (row.handle && registry.addressOf(row.handle) === self.address) ||
    (row.pane && self.paneKey && isEquivalentPaneKey(row.pane, self.paneKey))
  )
}

/** Drops this host's own work that came back as a remote claim beside its local one. */
function withoutRemoteCopies(
  claims: CrewParentClaim[],
  sourceFingerprint: CrewParentInputs['sourceFingerprint'],
  registry: Registry
): CrewParentClaim[] {
  const locals = new Map(claims.filter((row) => row.family === 'local').map((row) => [row.id, row]))
  return claims.filter((row) => {
    const local = locals.get(row.id)
    return !(
      row.family === 'remote' &&
      local &&
      sourceFingerprint &&
      row.home === sourceFingerprint &&
      local.runHome !== 'remote' &&
      local.run === row.run &&
      local.task === row.task &&
      sameWorker(local, row, registry) &&
      (!local.endpoint || !row.endpoint || local.endpoint === row.endpoint)
    )
  })
}

/** Which claims each claim was followed by: a retry, or a terminal handed from owner to owner. */
function claimSuccessors(
  claims: CrewParentClaim[],
  resources: CrewParentInputs['resources'],
  registry: Registry
): Map<string, Set<string>> {
  const byId = new Map<string, CrewParentClaim[]>()
  for (const row of claims) {
    const group = byId.get(row.id) ?? []
    group.push(row)
    byId.set(row.id, group)
  }
  const successors = new Map<string, Set<string>>()
  const edge = (a: CrewParentClaim, b: CrewParentClaim) => {
    if (claimKey(a) === claimKey(b) || !sameWorker(a, b, registry)) {
      return
    }
    const next = successors.get(claimKey(a)) ?? new Set<string>()
    next.add(claimKey(b))
    successors.set(claimKey(a), next)
  }
  for (const row of claims) {
    if (row.family === 'local' && row.retry) {
      for (const prior of byId.get(row.retry) ?? []) {
        if (prior.family === 'local' && prior.task === row.task && prior.run === row.run) {
          edge(prior, row)
        }
      }
    }
  }
  for (const resource of resources) {
    const owners = provenOwnerChain(resource, byId)
    for (let i = 1; i < owners.length; i++) {
      edge(owners[i - 1], owners[i])
    }
  }
  return successors
}

/** A terminal's claims from its first owner to its current one; empty unless every link is proven. */
function provenOwnerChain(
  resource: CrewParentInputs['resources'][number],
  byId: ReadonlyMap<string, CrewParentClaim[]>
): CrewParentClaim[] {
  const prior = z.array(z.string()).safeParse(parseJsonOrNull(resource.prior))
  const { process, pane } = resource
  if (
    !prior.success ||
    resource.ownership === 'external' ||
    !process ||
    !pane ||
    resource.endpointProcess !== process ||
    prior.data[0] !== resource.origin ||
    new Set([...prior.data, resource.owner]).size !== prior.data.length + 1
  ) {
    return []
  }
  const chain = [...prior.data, resource.owner].map((id) => byId.get(id) ?? [])
  if (chain.some((group) => group.length !== 1)) {
    return []
  }
  const rows = chain.flat()
  const sameTerminal = (row: CrewParentClaim): boolean =>
    row.process === process &&
    (row.host === resource.host ||
      Boolean(row.family === 'remote' && row.endpoint && row.endpoint === resource.endpoint)) &&
    Boolean(row.pane && isEquivalentPaneKey(row.pane, pane))
  return rows.at(-1)!.endpoint === resource.endpoint && rows.every(sameTerminal) ? rows : []
}

/** Another host's worker is known here only by its Run. */
function remoteManagerOf(row: CrewParentClaim): CrewParentRelation {
  const address = `run:${row.run}`
  const parent: Party = { address, terminalHandle: null, orcaSessionId: null, paneKey: null }
  return { parent, address, key: JSON.stringify([row.home, address]) }
}

/** The Dispatch's creator, else its Run's coordinator; null when that is the party itself. */
function localManagerOf(
  row: CrewParentClaim,
  self: Party,
  registry: Registry,
  hostKey: CrewReadDependencies['hostKey'],
  creators: ReadonlyMap<string, CrewParentInputs['creators'][number]>,
  creatorAssignments: ReadonlyMap<string, CrewAssignmentRow>
): CrewParentRelation | null {
  const creator = row.creator ? creators.get(row.creator) : undefined
  const parent =
    (creator
      ? registry.party(
          creator.session,
          creator.handle,
          creator.pane,
          `dispatch:${creator.id}`,
          creator.process
        )
      : undefined) ?? registry.party(row.creatorSession, row.creatorHandle, row.creatorPane)
  const coordinator = registry.party(
    row.coordinatorSession,
    row.coordinator,
    row.coordinatorPane,
    `run:${row.run}`
  )
  const chosen = parent?.address !== self.address ? (parent ?? coordinator) : coordinator
  if (!chosen || chosen.address === self.address) {
    return null
  }
  const key = JSON.stringify([hostKey, chosen.address])
  if (chosen !== parent) {
    return { parent: chosen, address: `run:${row.run}`, key, assignment: undefined }
  }
  return creator
    ? {
        parent: chosen,
        address: `dispatch:${creator.id}`,
        key,
        assignment: creatorAssignments.get(creator.id)
      }
    : { parent: chosen, address: chosen.address, key, assignment: undefined }
}
