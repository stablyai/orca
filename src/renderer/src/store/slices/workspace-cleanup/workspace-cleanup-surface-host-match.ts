import type { AppState } from '../../types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  getOpenFileExecutionHostId,
  hasOpenFileExecutionHostEvidence
} from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { getBrowserPageRemoteOwnerEnvironmentId } from '@/runtime/browser/ownership/remote-browser-tab-ownership'

export type HostMatchFn = (hostId: ExecutionHostId) => boolean

export type HostScopeContext = {
  stampedHostId?: ExecutionHostId
  hasMultipleHosts: boolean
  hasMultipleNonRuntimeHosts: boolean
  pairedWebHostId: ExecutionHostId | null
}

export type HostScopedCleanupTerminalTab = {
  id: string
  title: string
  ptyIds: string[]
}

const EMPTY_REMOTE_BROWSER_HANDLES: AppState['remoteBrowserPageHandlesByPageId'] = {}

function matchesNonRuntimeSurface(
  candidateHostId: ExecutionHostId,
  matchesHost: HostMatchFn,
  context: HostScopeContext
): boolean {
  if (context.pairedWebHostId) {
    return matchesHost(context.pairedWebHostId)
  }
  if (parseExecutionHostId(candidateHostId)?.kind === 'runtime') {
    return false
  }
  if (!context.hasMultipleHosts) {
    return true
  }
  if (context.stampedHostId) {
    return matchesHost(context.stampedHostId)
  }
  return context.hasMultipleNonRuntimeHosts ? matchesHost(LOCAL_EXECUTION_HOST_ID) : true
}

export function openFileBelongsToCandidate(
  file: AppState['openFiles'][number],
  candidateHostId: ExecutionHostId,
  matchesHost: HostMatchFn,
  context: HostScopeContext
): boolean {
  if (hasOpenFileExecutionHostEvidence(file)) {
    return matchesHost(getOpenFileExecutionHostId(file))
  }
  if (!context.hasMultipleHosts) {
    return true
  }
  return context.stampedHostId
    ? matchesHost(context.stampedHostId)
    : matchesNonRuntimeSurface(candidateHostId, matchesHost, context)
}

export function matchTerminalTabToCandidate(
  tab: { id: string; title: string; ptyId?: string | null },
  state: AppState,
  candidateHostId: ExecutionHostId,
  matchesHost: HostMatchFn,
  context: HostScopeContext
): HostScopedCleanupTerminalTab | null {
  const explicitLivePtyIds = state.ptyIdsByTabId?.[tab.id]
  const livePtyIds = new Set<string>(explicitLivePtyIds ?? [])
  // Workspace sleep with keepIdentifiers retains tab.ptyId while clearing ptyIdsByTabId[tab.id] to [].
  if (explicitLivePtyIds === undefined && tab.ptyId) {
    livePtyIds.add(tab.ptyId)
  }
  const evidencePtyIds = new Set<string>(livePtyIds)
  if (tab.ptyId) {
    evidencePtyIds.add(tab.ptyId)
  }
  const ptyIdsByLeafId = state.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId
  if (ptyIdsByLeafId) {
    for (const ptyId of Object.values(ptyIdsByLeafId)) {
      if (ptyId) {
        evidencePtyIds.add(ptyId)
      }
    }
  }

  const explicitPtyHosts = new Set<ExecutionHostId>()
  let hasForeignPty = false
  let hasLiveUnprefixedPty = false
  for (const ptyId of evidencePtyIds) {
    const ptyHost = getPtyExecutionHost(ptyId)
    if (ptyHost === 'foreign') {
      hasForeignPty = true
    } else if (ptyHost !== null) {
      explicitPtyHosts.add(ptyHost)
    } else if (livePtyIds.has(ptyId)) {
      hasLiveUnprefixedPty = true
    }
  }

  const unprefixedHost = context.pairedWebHostId ?? LOCAL_EXECUTION_HOST_ID
  const unprefixedAllowed = !context.hasMultipleHosts || matchesHost(unprefixedHost)
  const foreignAllowed =
    candidateHostId !== LOCAL_EXECUTION_HOST_ID &&
    (!context.hasMultipleHosts || !context.stampedHostId || matchesHost(context.stampedHostId))
  const belongs =
    explicitPtyHosts.size > 0
      ? [...explicitPtyHosts].some(matchesHost) || (hasLiveUnprefixedPty && unprefixedAllowed)
      : hasForeignPty
        ? foreignAllowed
        : hasLiveUnprefixedPty
          ? unprefixedAllowed
          : !context.hasMultipleHosts
            ? true
            : context.stampedHostId
              ? matchesHost(context.stampedHostId)
              : matchesNonRuntimeSurface(candidateHostId, matchesHost, context)
  if (!belongs) {
    return null
  }
  const scopedLivePtyIds = [...livePtyIds].filter((ptyId) => {
    const ptyHost = getPtyExecutionHost(ptyId)
    if (ptyHost === 'foreign') {
      return foreignAllowed
    }
    return ptyHost !== null ? matchesHost(ptyHost) : unprefixedAllowed
  })
  return { id: tab.id, title: tab.title, ptyIds: scopedLivePtyIds }
}

export function browserTabBelongsToCandidate(
  workspaceId: string,
  state: AppState,
  candidateHostId: ExecutionHostId,
  matchesHost: HostMatchFn,
  context: HostScopeContext
): boolean {
  const handleState = state.remoteBrowserPageHandlesByPageId
    ? state
    : { remoteBrowserPageHandlesByPageId: EMPTY_REMOTE_BROWSER_HANDLES }
  const explicitRuntimeHosts: ExecutionHostId[] = []
  let hasNonRuntimePage = false
  for (const page of state.browserPagesByWorkspace?.[workspaceId] ?? []) {
    const remoteEnvId = getBrowserPageRemoteOwnerEnvironmentId(handleState, page)
    if (remoteEnvId) {
      explicitRuntimeHosts.push(toRuntimeExecutionHostId(remoteEnvId))
    } else if (page.browserRuntimeEnvironmentId === null) {
      hasNonRuntimePage = true
    }
  }
  if (explicitRuntimeHosts.length > 0) {
    if (explicitRuntimeHosts.some(matchesHost)) {
      return true
    }
    if (!hasNonRuntimePage) {
      return false
    }
  }
  if (hasNonRuntimePage) {
    return matchesNonRuntimeSurface(candidateHostId, matchesHost, context)
  }
  if (!context.hasMultipleHosts) {
    return true
  }
  return context.stampedHostId
    ? matchesHost(context.stampedHostId)
    : matchesNonRuntimeSurface(candidateHostId, matchesHost, context)
}
