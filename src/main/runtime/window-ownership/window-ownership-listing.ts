import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type {
  WindowListEntry,
  WindowOwnershipListResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { EMPTY_VIEW, type WindowOwnershipState } from './window-ownership-state'

export function describeOwnedWindowTitle(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): string {
  if (windowKey === MAIN_WINDOW_KEY) {
    return 'Main Window'
  }
  const primary = state.claimsByWindow.get(windowKey)?.[0]
  if (!primary) {
    return windowKey
  }
  const described = ports.catalog.describeClaimTitle?.(primary)?.trim()
  if (described) {
    return described
  }
  return primary.kind === 'project' ? primary.repoId : primary.workspaceKey
}

export function buildWindowOwnershipList(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts
): WindowOwnershipListResult {
  const snapshot = state.claimsSnapshot()
  const windows: WindowListEntry[] = [
    {
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      title: 'Main Window',
      focused: ports.windows.isFocused?.(MAIN_WINDOW_KEY) === true,
      claims: [],
      view: {
        activeWorkspace: ports.catalog.getMainActiveWorkspace(),
        activeRepoId: ports.catalog.getMainActiveRepoId()
      },
      live: ports.windows.isLive(MAIN_WINDOW_KEY)
    }
  ]
  for (const entry of snapshot.claims) {
    const primary = entry.claims[0]
    if (!primary || (primary.kind !== 'project' && primary.kind !== 'workspace')) {
      continue
    }
    windows.push({
      windowKey: entry.windowKey,
      kind: primary.kind,
      title: describeOwnedWindowTitle(state, ports, entry.windowKey),
      focused: ports.windows.isFocused?.(entry.windowKey) === true,
      claims: entry.claims,
      view: state.viewsByWindow.get(entry.windowKey) ?? EMPTY_VIEW,
      live: ports.windows.isLive(entry.windowKey)
    })
  }
  return { windows, claims: snapshot.claims, ownerByWorkspace: snapshot.ownerByWorkspace }
}
