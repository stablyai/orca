import type { TerminalEnvironmentMatchResult } from '../../../../src/shared/bots/bot-terminal-references'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { MobileRelayHostRelay } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'

export type MobileTerminalHostPlace = {
  hostId: string
  executionHost?: ExecutionHostId
}

export type MobileTerminalDirectHostCandidate = {
  hostId: string
  name: string
  machineName?: string | null
  runtimeId?: string | null
  installationId?: string | null
  /** True when `runtimeId`/`installationId`/`machineName` came from a live connected `status.get` reply. */
  hasLiveStatus?: boolean
  /** Direct connection epoch that proved `hasLiveStatus`, when known. */
  liveStatusEpoch?: string | null
}

export type MobileTerminalRelayedHostCandidate = {
  pairedHostId: string
  executionHost: `runtime:${string}`
  name: string
  installationId?: string | null
  relay?: MobileRelayHostRelay
}

export type UnifiedHostCandidate = {
  id: string
  aliasIds: string[]
  name: string
  aliasNames: string[]
  runtimeId: string | null
  /** Live-verified runtimeId when known (`null` for idle/unprobed direct hosts or relayed-only entries). */
  liveRuntimeId: string | null
  installationId: string | null
  machineName: string | null
  places: MobileTerminalHostPlace[]
}

export type CandidateMatchKind = 'id' | 'installationId' | 'name'

export type UnifiedCandidateMatchResult =
  | { kind: 'matched'; item: UnifiedHostCandidate; matchKind: CandidateMatchKind }
  | Extract<TerminalEnvironmentMatchResult<UnifiedHostCandidate>, { kind: 'ambiguous' | 'missing' }>

type CandidateBuilder = UnifiedHostCandidate & {
  readyRelayPlaces: MobileTerminalHostPlace[]
  deferredRelayPlaces: MobileTerminalHostPlace[]
}

export function bareRuntimeSelector(selector: string): string {
  const trimmed = selector.trim()
  return trimmed.startsWith('runtime:') ? trimmed.slice('runtime:'.length) : trimmed
}

function addUniqueId(list: string[], primaryId: string, candidateId: string): void {
  if (!candidateId || candidateId === primaryId || list.includes(candidateId)) {
    return
  }
  list.push(candidateId)
}

function addUniqueName(list: string[], primaryName: string, candidateName: string): void {
  const trimmed = candidateName.trim()
  if (!trimmed) {
    return
  }
  const lowered = trimmed.toLowerCase()
  if (
    primaryName.trim().toLowerCase() === lowered ||
    list.some((existing) => existing.trim().toLowerCase() === lowered)
  ) {
    return
  }
  list.push(trimmed)
}

function addUniquePlace(list: MobileTerminalHostPlace[], next: MobileTerminalHostPlace): void {
  const exists = list.some(
    (entry) => entry.hostId === next.hostId && entry.executionHost === next.executionHost
  )
  if (!exists) {
    list.push(next)
  }
}

function appendRelayPlace(
  builder: CandidateBuilder,
  relayPlace: MobileTerminalHostPlace,
  relay: MobileRelayHostRelay | undefined
): void {
  if (relay === 'unavailable' || relay === 'update-needed') {
    addUniquePlace(builder.deferredRelayPlaces, relayPlace)
  } else {
    addUniquePlace(builder.readyRelayPlaces, relayPlace)
  }
}

export function buildUnifiedCandidates(
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): UnifiedHostCandidate[] {
  const directByInstallation = new Map<string, CandidateBuilder>()
  const directByRuntimeId = new Map<string, CandidateBuilder>()
  const relayedByInstallation = new Map<string, CandidateBuilder>()
  const builders: CandidateBuilder[] = []

  for (const host of directHosts) {
    const runtimeId = host.runtimeId?.trim() || null
    const installationId = host.installationId?.trim() || null
    const builder: CandidateBuilder = {
      id: host.hostId,
      aliasIds: [],
      name: host.name,
      aliasNames: [],
      runtimeId,
      liveRuntimeId: host.hasLiveStatus === false ? null : runtimeId,
      installationId,
      machineName: host.machineName ?? null,
      places: [{ hostId: host.hostId }],
      readyRelayPlaces: [],
      deferredRelayPlaces: []
    }
    if (installationId && !directByInstallation.has(installationId)) {
      directByInstallation.set(installationId, builder)
    }
    if (runtimeId && !directByRuntimeId.has(runtimeId)) {
      directByRuntimeId.set(runtimeId, builder)
    }
    builders.push(builder)
  }

  for (const relayed of relayedHosts) {
    const parsed = parseExecutionHostId(relayed.executionHost)
    const bareId = parsed?.kind === 'runtime' ? parsed.environmentId : relayed.executionHost
    const relayPlace: MobileTerminalHostPlace = {
      hostId: relayed.pairedHostId,
      executionHost: relayed.executionHost
    }
    // Prefer a direct pairing over a relayed twin, while keeping the relay environment selector and route usable.
    const directTwin =
      (relayed.installationId ? directByInstallation.get(relayed.installationId) : undefined) ??
      directByRuntimeId.get(bareId)
    if (directTwin) {
      addUniqueId(directTwin.aliasIds, directTwin.id, bareId)
      addUniqueName(directTwin.aliasNames, directTwin.name, relayed.name)
      appendRelayPlace(directTwin, relayPlace, relayed.relay)
      continue
    }
    // Merge relayed twins of the same server installation so selectors stay unambiguous and keep every route.
    const existingRelayed = relayed.installationId
      ? relayedByInstallation.get(relayed.installationId)
      : undefined
    if (existingRelayed) {
      addUniqueId(existingRelayed.aliasIds, existingRelayed.id, bareId)
      addUniqueName(existingRelayed.aliasNames, existingRelayed.name, relayed.name)
      appendRelayPlace(existingRelayed, relayPlace, relayed.relay)
      continue
    }
    const builder: CandidateBuilder = {
      id: bareId,
      aliasIds: [],
      name: relayed.name,
      aliasNames: [],
      runtimeId: null,
      liveRuntimeId: null,
      installationId: relayed.installationId ?? null,
      machineName: null,
      places: [],
      readyRelayPlaces: [],
      deferredRelayPlaces: []
    }
    appendRelayPlace(builder, relayPlace, relayed.relay)
    if (relayed.installationId) {
      relayedByInstallation.set(relayed.installationId, builder)
    }
    builders.push(builder)
  }

  return builders.map((builder) => {
    const places = [...builder.places]
    for (const relayPlace of builder.readyRelayPlaces) {
      addUniquePlace(places, relayPlace)
    }
    for (const relayPlace of builder.deferredRelayPlaces) {
      addUniquePlace(places, relayPlace)
    }
    return {
      id: builder.id,
      aliasIds: builder.aliasIds,
      name: builder.name,
      aliasNames: builder.aliasNames,
      runtimeId: builder.runtimeId,
      liveRuntimeId: builder.liveRuntimeId,
      installationId: builder.installationId,
      machineName: builder.machineName,
      places
    }
  })
}

function matchesIdSelector(candidateId: string, trimmed: string, bareId: string): boolean {
  return candidateId === trimmed || candidateId === bareId || `runtime:${candidateId}` === trimmed
}

export function matchUnifiedCandidate(
  selector: string,
  candidates: readonly UnifiedHostCandidate[],
  options?: { allowNameMatch?: boolean }
): UnifiedCandidateMatchResult {
  const trimmed = selector.trim()
  if (!trimmed) {
    return { kind: 'missing' }
  }
  const bareId = bareRuntimeSelector(trimmed)
  const byId = candidates.filter(
    (candidate) =>
      matchesIdSelector(candidate.id, trimmed, bareId) ||
      candidate.aliasIds.some((alias) => matchesIdSelector(alias, trimmed, bareId)) ||
      (candidate.runtimeId !== null &&
        (candidate.runtimeId === trimmed || candidate.runtimeId === bareId))
  )
  if (byId.length === 1) {
    return { kind: 'matched', item: byId[0]!, matchKind: 'id' }
  }
  if (byId.length > 1) {
    return { kind: 'ambiguous', items: byId }
  }
  const byInstallation = candidates.filter(
    (candidate) => candidate.installationId !== null && candidate.installationId === trimmed
  )
  if (byInstallation.length === 1) {
    return { kind: 'matched', item: byInstallation[0]!, matchKind: 'installationId' }
  }
  if (byInstallation.length > 1) {
    return { kind: 'ambiguous', items: byInstallation }
  }
  if (options?.allowNameMatch === false) {
    return { kind: 'missing' }
  }
  const lowered = trimmed.toLowerCase()
  const byName = candidates.filter(
    (candidate) =>
      candidate.name.trim().toLowerCase() === lowered ||
      candidate.aliasNames.some((alias) => alias.trim().toLowerCase() === lowered)
  )
  if (byName.length === 1) {
    return { kind: 'matched', item: byName[0]!, matchKind: 'name' }
  }
  if (byName.length > 1) {
    return { kind: 'ambiguous', items: byName }
  }
  const byMachine = candidates.filter(
    (candidate) =>
      candidate.machineName !== null && candidate.machineName.trim().toLowerCase() === lowered
  )
  if (byMachine.length === 1) {
    return { kind: 'matched', item: byMachine[0]!, matchKind: 'name' }
  }
  if (byMachine.length > 1) {
    return { kind: 'ambiguous', items: byMachine }
  }
  return { kind: 'missing' }
}
