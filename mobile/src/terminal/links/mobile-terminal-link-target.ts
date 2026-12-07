import {
  isLocalTerminalEnvironment,
  type BotTerminalReference
} from '../../../../src/shared/bots/bot-terminal-references'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import type { MobileTerminalLinkOrigin } from '../../components/markdown/links/markdown-terminal-link-handler'
import {
  bareRuntimeSelector,
  buildUnifiedCandidates,
  matchUnifiedCandidate,
  type MobileTerminalDirectHostCandidate,
  type MobileTerminalHostPlace,
  type MobileTerminalRelayedHostCandidate,
  type UnifiedHostCandidate
} from './mobile-terminal-host-matching'

export type {
  MobileTerminalDirectHostCandidate,
  MobileTerminalHostPlace,
  MobileTerminalRelayedHostCandidate
} from './mobile-terminal-host-matching'

export type MobileTerminalTargetResolution =
  | { kind: 'targets'; targets: MobileTerminalHostPlace[] }
  | { kind: 'ambiguous' }
  | { kind: 'missing' }

export type MobileTerminalTargetMatch =
  | { kind: 'targets'; targets: MobileTerminalHostPlace[]; isNameOnly: boolean }
  | { kind: 'ambiguous' }
  | { kind: 'missing' }

export type MobileClientFocusMatchSource =
  | 'origin'
  | 'targetRuntimeId'
  | 'environmentId'
  | 'environmentName'

export type MobileClientFocusMatch =
  | {
      kind: 'targets'
      places: MobileTerminalHostPlace[]
      matchedBy: MobileClientFocusMatchSource
      isNameOnly: boolean
    }
  | { kind: 'missing' }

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

/** Resolves a `terminal:` link's environment selector and reports whether matching relied on name/machineName alone. */
export function resolveMobileTerminalEnvironmentMatch(
  reference: BotTerminalReference,
  origin: MobileTerminalLinkOrigin | null,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): MobileTerminalTargetMatch {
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
        ],
        isNameOnly: false
      }
    }
    if (directHosts.length === 1) {
      return { kind: 'targets', targets: [{ hostId: directHosts[0]!.hostId }], isNameOnly: false }
    }
    return { kind: 'missing' }
  }

  if (isLocalTerminalEnvironment(reference.environment)) {
    if (!origin) {
      return directHosts.length === 1
        ? { kind: 'targets', targets: [{ hostId: directHosts[0]!.hostId }], isNameOnly: false }
        : { kind: 'missing' }
    }
    if (origin.executionHost && origin.executionHost !== LOCAL_EXECUTION_HOST_ID) {
      return {
        kind: 'targets',
        targets: [
          { hostId: origin.hostId, executionHost: origin.executionHost },
          { hostId: origin.hostId }
        ],
        isNameOnly: false
      }
    }
    return { kind: 'targets', targets: [{ hostId: origin.hostId }], isNameOnly: false }
  }

  const candidates = buildUnifiedCandidates(directHosts, relayedHosts)
  const matched = matchUnifiedCandidate(reference.environment, candidates)
  if (matched.kind === 'matched') {
    return {
      kind: 'targets',
      targets: matched.item.places,
      isNameOnly: matched.matchKind === 'name'
    }
  }
  return { kind: matched.kind }
}

/** Resolves a `terminal:` link's environment selector to one or more mobile host places to try. */
export function resolveMobileTerminalEnvironmentTargets(
  reference: BotTerminalReference,
  origin: MobileTerminalLinkOrigin | null,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): MobileTerminalTargetResolution {
  const matched = resolveMobileTerminalEnvironmentMatch(reference, origin, directHosts, relayedHosts)
  if (matched.kind === 'targets') {
    return { kind: 'targets', targets: matched.targets }
  }
  return matched
}

function hasConflictingLiveRuntimeId(
  candidate: UnifiedHostCandidate,
  expectedRuntimeId: string | null
): boolean {
  if (!expectedRuntimeId || !candidate.liveRuntimeId) {
    return false
  }
  return bareRuntimeSelector(candidate.liveRuntimeId) !== bareRuntimeSelector(expectedRuntimeId)
}

/** Resolves mobile host places for `terminalFocusRequested`, reporting match provenance and rejecting runtime ID conflicts. */
export function resolveMobileClientFocusMatch(
  originHostId: string,
  target: Pick<TerminalClientFocusTarget, 'targetRuntimeId' | 'environmentId' | 'environmentName'>,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): MobileClientFocusMatch {
  const hasRemoteTarget = Boolean(
    target.targetRuntimeId || target.environmentId || target.environmentName
  )
  if (!hasRemoteTarget) {
    return {
      kind: 'targets',
      places: [{ hostId: originHostId }],
      matchedBy: 'origin',
      isNameOnly: false
    }
  }
  const candidates = buildUnifiedCandidates(directHosts, relayedHosts)
  const expectedRuntimeId = target.targetRuntimeId?.trim() || null
  const selectors: readonly {
    source: Exclude<MobileClientFocusMatchSource, 'origin'>
    value: string | null | undefined
    allowNameMatch: boolean
  }[] = [
    { source: 'targetRuntimeId', value: target.targetRuntimeId, allowNameMatch: false },
    { source: 'environmentId', value: target.environmentId, allowNameMatch: false },
    { source: 'environmentName', value: target.environmentName, allowNameMatch: true }
  ]
  for (const entry of selectors) {
    if (!entry.value) {
      continue
    }
    const matched = matchUnifiedCandidate(entry.value, candidates, {
      allowNameMatch: entry.allowNameMatch
    })
    if (matched.kind === 'matched' && !hasConflictingLiveRuntimeId(matched.item, expectedRuntimeId)) {
      return {
        kind: 'targets',
        places: matched.item.places,
        matchedBy: entry.source,
        isNameOnly: matched.matchKind === 'name'
      }
    }
  }
  return { kind: 'missing' }
}

/** Resolves all mobile host places (including alternate relay routes) for a `terminalFocusRequested` target. */
export function resolveMobileClientFocusTargets(
  originHostId: string,
  target: Pick<TerminalClientFocusTarget, 'targetRuntimeId' | 'environmentId' | 'environmentName'>,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): MobileTerminalHostPlace[] {
  const resolved = resolveMobileClientFocusMatch(originHostId, target, directHosts, relayedHosts)
  return resolved.kind === 'targets' ? resolved.places : []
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
