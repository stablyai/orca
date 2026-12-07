import {
  isLocalTerminalEnvironment,
  resolveTerminalEnvironmentMatch,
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
  name: string
  runtimeId: string | null
  installationId: string | null
  machineName: string | null
  place: MobileTerminalHostPlace
}

function buildUnifiedCandidates(
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): UnifiedCandidate[] {
  const directInstallations = new Set<string>()
  const directRuntimeIds = new Set<string>()
  const candidates: UnifiedCandidate[] = []

  for (const host of directHosts) {
    if (host.installationId) {
      directInstallations.add(host.installationId)
    }
    if (host.runtimeId) {
      directRuntimeIds.add(host.runtimeId)
    }
    candidates.push({
      id: host.hostId,
      name: host.name,
      runtimeId: host.runtimeId ?? null,
      installationId: host.installationId ?? null,
      machineName: host.machineName ?? null,
      place: { hostId: host.hostId }
    })
  }

  for (const relayed of relayedHosts) {
    // Prefer a direct pairing over a relayed twin for the same server installation.
    if (relayed.installationId && directInstallations.has(relayed.installationId)) {
      continue
    }
    const parsed = parseExecutionHostId(relayed.executionHost)
    const bareId = parsed?.kind === 'runtime' ? parsed.environmentId : relayed.executionHost
    if (directRuntimeIds.has(bareId)) {
      continue
    }
    candidates.push({
      id: bareId,
      name: relayed.name,
      runtimeId: relayed.installationId ?? null,
      installationId: relayed.installationId ?? null,
      machineName: null,
      place: { hostId: relayed.pairedHostId, executionHost: relayed.executionHost }
    })
  }

  return candidates
}

function matchCandidate(
  selector: string,
  candidates: readonly UnifiedCandidate[]
): TerminalEnvironmentMatchResult<UnifiedCandidate> {
  const primary = resolveTerminalEnvironmentMatch(selector, candidates)
  if (primary.kind !== 'missing') {
    return primary
  }
  const trimmed = selector.trim()
  if (!trimmed) {
    return { kind: 'missing' }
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
    return { kind: 'targets', targets: [matched.item.place] }
  }
  return { kind: matched.kind }
}

/** Resolves which mobile host/server owns a `terminalFocusRequested` target sent by `originHostId`. */
export function resolveMobileClientFocusTarget(
  originHostId: string,
  target: Pick<TerminalClientFocusTarget, 'targetRuntimeId' | 'environmentId' | 'environmentName'>,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
): MobileTerminalHostPlace | null {
  const hasRemoteTarget = Boolean(
    target.targetRuntimeId || target.environmentId || target.environmentName
  )
  if (!hasRemoteTarget) {
    return { hostId: originHostId }
  }
  const candidates = buildUnifiedCandidates(directHosts, relayedHosts)
  for (const selector of [target.targetRuntimeId, target.environmentId, target.environmentName]) {
    if (!selector) {
      continue
    }
    const matched = matchCandidate(selector, candidates)
    if (matched.kind === 'matched') {
      return matched.item.place
    }
  }
  return null
}
