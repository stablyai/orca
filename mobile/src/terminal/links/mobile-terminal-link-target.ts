import {
  isLocalTerminalEnvironment,
  type BotTerminalReference,
  type TerminalEnvironmentMatchResult
} from '../../../../src/shared/bots/bot-terminal-references'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import type { MobileTerminalLinkOrigin } from '../../components/markdown/links/markdown-terminal-link-handler'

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
}

export type MobileTerminalRelayedHostCandidate = {
  pairedHostId: string
  executionHost: `runtime:${string}`
  name: string
  installationId?: string | null
}

export type MobileTerminalTargetResolution =
  | { kind: 'targets'; targets: MobileTerminalHostPlace[] }
  | { kind: 'ambiguous' }
  | { kind: 'missing' }

type UnifiedCandidate = {
  id: string
  aliasIds: string[]
  name: string
  aliasNames: string[]
  runtimeId: string | null
  installationId: string | null
  machineName: string | null
  places: MobileTerminalHostPlace[]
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

function buildUnifiedCandidates(
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): UnifiedCandidate[] {
  const directByInstallation = new Map<string, UnifiedCandidate>()
  const directByRuntimeId = new Map<string, UnifiedCandidate>()
  const relayedByInstallation = new Map<string, UnifiedCandidate>()
  const candidates: UnifiedCandidate[] = []

  for (const host of directHosts) {
    const candidate: UnifiedCandidate = {
      id: host.hostId,
      aliasIds: [],
      name: host.name,
      aliasNames: [],
      runtimeId: host.runtimeId ?? null,
      installationId: host.installationId ?? null,
      machineName: host.machineName ?? null,
      places: [{ hostId: host.hostId }]
    }
    if (host.installationId && !directByInstallation.has(host.installationId)) {
      directByInstallation.set(host.installationId, candidate)
    }
    if (host.runtimeId && !directByRuntimeId.has(host.runtimeId)) {
      directByRuntimeId.set(host.runtimeId, candidate)
    }
    candidates.push(candidate)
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
      addUniquePlace(directTwin.places, relayPlace)
      continue
    }
    // Merge relayed twins of the same server installation so selectors stay unambiguous and keep every route.
    const existingRelayed = relayed.installationId
      ? relayedByInstallation.get(relayed.installationId)
      : undefined
    if (existingRelayed) {
      addUniqueId(existingRelayed.aliasIds, existingRelayed.id, bareId)
      addUniqueName(existingRelayed.aliasNames, existingRelayed.name, relayed.name)
      addUniquePlace(existingRelayed.places, relayPlace)
      continue
    }
    const candidate: UnifiedCandidate = {
      id: bareId,
      aliasIds: [],
      name: relayed.name,
      aliasNames: [],
      runtimeId: null,
      installationId: relayed.installationId ?? null,
      machineName: null,
      places: [relayPlace]
    }
    if (relayed.installationId) {
      relayedByInstallation.set(relayed.installationId, candidate)
    }
    candidates.push(candidate)
  }

  return candidates
}

function matchesIdSelector(candidateId: string, trimmed: string, bareId: string): boolean {
  return candidateId === trimmed || candidateId === bareId || `runtime:${candidateId}` === trimmed
}

function matchCandidate(
  selector: string,
  candidates: readonly UnifiedCandidate[]
): TerminalEnvironmentMatchResult<UnifiedCandidate> {
  const trimmed = selector.trim()
  if (!trimmed) {
    return { kind: 'missing' }
  }
  const bareId = trimmed.startsWith('runtime:') ? trimmed.slice('runtime:'.length) : trimmed
  const byId = candidates.filter(
    (candidate) =>
      matchesIdSelector(candidate.id, trimmed, bareId) ||
      candidate.aliasIds.some((alias) => matchesIdSelector(alias, trimmed, bareId)) ||
      (candidate.runtimeId !== null &&
        (candidate.runtimeId === trimmed || candidate.runtimeId === bareId))
  )
  if (byId.length === 1) {
    return { kind: 'matched', item: byId[0]! }
  }
  if (byId.length > 1) {
    return { kind: 'ambiguous', items: byId }
  }
  const byInstallation = candidates.filter(
    (candidate) => candidate.installationId !== null && candidate.installationId === trimmed
  )
  if (byInstallation.length === 1) {
    return { kind: 'matched', item: byInstallation[0]! }
  }
  if (byInstallation.length > 1) {
    return { kind: 'ambiguous', items: byInstallation }
  }
  const lowered = trimmed.toLowerCase()
  const byName = candidates.filter(
    (candidate) =>
      candidate.name.trim().toLowerCase() === lowered ||
      candidate.aliasNames.some((alias) => alias.trim().toLowerCase() === lowered)
  )
  if (byName.length === 1) {
    return { kind: 'matched', item: byName[0]! }
  }
  if (byName.length > 1) {
    return { kind: 'ambiguous', items: byName }
  }
  const byMachine = candidates.filter(
    (candidate) =>
      candidate.machineName !== null && candidate.machineName.trim().toLowerCase() === lowered
  )
  if (byMachine.length === 1) {
    return { kind: 'matched', item: byMachine[0]! }
  }
  if (byMachine.length > 1) {
    return { kind: 'ambiguous', items: byMachine }
  }
  return { kind: 'missing' }
}

/** Resolves bare or `local` terminal links directly from their origin without host/relay discovery. */
export function resolveOriginScopedMobileTerminalTargets(
  reference: BotTerminalReference,
  origin: MobileTerminalLinkOrigin | null
): MobileTerminalHostPlace[] | null {
  if (!origin) {
    return null
  }
  if (reference.environment !== null && !isLocalTerminalEnvironment(reference.environment)) {
    return null
  }
  const resolved = resolveMobileTerminalEnvironmentTargets(reference, origin, [], [])
  return resolved.kind === 'targets' ? resolved.targets : null
}

/** Resolves a `terminal:` link's environment selector to one or more mobile host places to try. */
export function resolveMobileTerminalEnvironmentTargets(
  reference: BotTerminalReference,
  origin: MobileTerminalLinkOrigin | null,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): MobileTerminalTargetResolution {
  if (reference.environment === null) {
    if (origin) {
      return {
        kind: 'targets',
        targets: [
          {
            hostId: origin.hostId,
            ...(origin.executionHost && origin.executionHost !== LOCAL_EXECUTION_HOST_ID
              ? { executionHost: origin.executionHost }
              : {})
          }
        ]
      }
    }
    if (directHosts.length === 1) {
      return { kind: 'targets', targets: [{ hostId: directHosts[0]!.hostId }] }
    }
    return { kind: 'missing' }
  }

  if (isLocalTerminalEnvironment(reference.environment)) {
    if (!origin) {
      return directHosts.length === 1
        ? { kind: 'targets', targets: [{ hostId: directHosts[0]!.hostId }] }
        : { kind: 'missing' }
    }
    if (origin.executionHost && origin.executionHost !== LOCAL_EXECUTION_HOST_ID) {
      return {
        kind: 'targets',
        targets: [
          { hostId: origin.hostId, executionHost: origin.executionHost },
          { hostId: origin.hostId }
        ]
      }
    }
    return { kind: 'targets', targets: [{ hostId: origin.hostId }] }
  }

  const candidates = buildUnifiedCandidates(directHosts, relayedHosts)
  const matched = matchCandidate(reference.environment, candidates)
  if (matched.kind === 'matched') {
    return { kind: 'targets', targets: matched.item.places }
  }
  return { kind: matched.kind }
}

/** Resolves all mobile host places (including alternate relay routes) for a `terminalFocusRequested` target. */
export function resolveMobileClientFocusTargets(
  originHostId: string,
  target: Pick<TerminalClientFocusTarget, 'targetRuntimeId' | 'environmentId' | 'environmentName'>,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): MobileTerminalHostPlace[] {
  const hasRemoteTarget = Boolean(
    target.targetRuntimeId || target.environmentId || target.environmentName
  )
  if (!hasRemoteTarget) {
    return [{ hostId: originHostId }]
  }
  const candidates = buildUnifiedCandidates(directHosts, relayedHosts)
  for (const selector of [target.targetRuntimeId, target.environmentId, target.environmentName]) {
    if (!selector) {
      continue
    }
    const matched = matchCandidate(selector, candidates)
    if (matched.kind === 'matched') {
      return matched.item.places
    }
  }
  return []
}

/** Resolves which mobile host/server owns a `terminalFocusRequested` target sent by `originHostId`. */
export function resolveMobileClientFocusTarget(
  originHostId: string,
  target: Pick<TerminalClientFocusTarget, 'targetRuntimeId' | 'environmentId' | 'environmentName'>,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): MobileTerminalHostPlace | null {
  return resolveMobileClientFocusTargets(originHostId, target, directHosts, relayedHosts)[0] ?? null
}
