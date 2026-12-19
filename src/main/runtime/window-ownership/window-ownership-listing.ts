import {
  MAIN_WINDOW_KEY,
  isNonFloatingWindowClaim,
  type WindowClaim,
  type WindowOwnershipView
} from '../../../shared/window-ownership/window-claims'
import type {
  WindowListEntry,
  WindowOwnershipListResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { EMPTY_VIEW, type WindowOwnershipState } from './window-ownership-state'
import { tabWindowTitle } from './window-tab-window-tabs'

export function mainWindowLabelFor(ports: WindowOwnershipPorts): string {
  return ports.windows.translateLabel?.('mainWindow') ?? 'Main Window'
}

function fallbackTitleForClaim(claim: WindowClaim): string {
  switch (claim.kind) {
    case 'project':
      return claim.repoId
    case 'bot':
      return claim.botId
    case 'workspace':
      return claim.workspaceKey
    case 'group':
      return claim.groupId
  }
}

/** Format a secondary window title; appends ` +N` when a workspace, bot or project window holds multiple peer claims. */
export function formatOwnedWindowClaimsTitle(
  baseTitle: string,
  claims: readonly WindowClaim[] | undefined
): string {
  if (!claims || claims.length <= 1) {
    return baseTitle
  }
  const firstKind = claims[0]?.kind
  if (firstKind !== 'workspace' && firstKind !== 'bot' && firstKind !== 'project') {
    return baseTitle
  }
  let peerCount = 0
  for (const claim of claims) {
    if (claim.kind === firstKind && isNonFloatingWindowClaim(claim)) {
      peerCount += 1
    }
  }
  return peerCount > 1 ? `${baseTitle} +${peerCount - 1}` : baseTitle
}

export function describeOwnedClaimsTitle(
  ports: WindowOwnershipPorts,
  claims: readonly WindowClaim[]
): string | null {
  const primary = claims[0]
  if (!primary) {
    return null
  }
  const floatingTerminalLabel = ports.windows.translateLabel?.('floatingTerminal')
  const base = ports.catalog.describeClaimTitle?.(primary, { floatingTerminalLabel }) ?? null
  return base ? formatOwnedWindowClaimsTitle(base, claims) : null
}

export function describeOwnedWindowTitle(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): string {
  if (windowKey === MAIN_WINDOW_KEY) {
    return mainWindowLabelFor(ports)
  }
  const claims = state.claimsByWindow.get(windowKey)
  const primary = claims?.[0]
  if (!primary) {
    return windowKey
  }
  const floatingTerminalLabel = ports.windows.translateLabel?.('floatingTerminal')
  const described =
    tabWindowTitle(state, ports, windowKey)?.trim() ||
    ports.catalog.describeClaimTitle?.(primary, { floatingTerminalLabel })?.trim()
  return formatOwnedWindowClaimsTitle(described || fallbackTitleForClaim(primary), claims)
}

/** Resolve all open secondary window titles in one catalog scan (used by title-status cache invalidation). */
export function describeAllOwnedWindowTitles(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts
): Map<string, string> {
  const result = new Map<string, string>()
  const entries: {
    readonly windowKey: string
    readonly primary: WindowClaim
    readonly claims: readonly WindowClaim[]
  }[] = []
  for (const [windowKey, claims] of state.claimsByWindow) {
    const primary = claims[0]
    if (primary) {
      entries.push({ windowKey, primary, claims })
    }
  }
  if (entries.length === 0) {
    return result
  }
  const floatingTerminalLabel = ports.windows.translateLabel?.('floatingTerminal')
  const primaryClaims = entries.map((entry) => entry.primary)
  const titles = ports.catalog.describeClaimTitles
    ? ports.catalog.describeClaimTitles(primaryClaims, { floatingTerminalLabel })
    : primaryClaims.map(
        (claim) => ports.catalog.describeClaimTitle?.(claim, { floatingTerminalLabel }) ?? null
      )
  entries.forEach((entry, index) => {
    const described = tabWindowTitle(state, ports, entry.windowKey)?.trim() || titles[index]?.trim()
    result.set(
      entry.windowKey,
      formatOwnedWindowClaimsTitle(described || fallbackTitleForClaim(entry.primary), entry.claims)
    )
  })
  return result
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
      title: mainWindowLabelFor(ports),
      focused: ports.windows.isFocused?.(MAIN_WINDOW_KEY) === true,
      claims: [],
      view: {
        activeWorkspace: ports.catalog.getMainActiveWorkspace(),
        activeRepoId: ports.catalog.getMainActiveRepoId()
      },
      live: ports.windows.isLive(MAIN_WINDOW_KEY)
    }
  ]

  const secondaryEntries: {
    readonly windowKey: string
    readonly primary: WindowClaim
    readonly claims: readonly WindowClaim[]
  }[] = []
  for (const entry of snapshot.claims) {
    const primary = entry.claims[0]
    if (!primary) {
      continue
    }
    secondaryEntries.push({ windowKey: entry.windowKey, primary, claims: entry.claims })
  }

  const floatingTerminalLabel = ports.windows.translateLabel?.('floatingTerminal')
  const primaryClaims = secondaryEntries.map((entry) => entry.primary)
  // Resolve every open window title from a single catalog scan instead of scanning per window.
  const titles = ports.catalog.describeClaimTitles
    ? ports.catalog.describeClaimTitles(primaryClaims, { floatingTerminalLabel })
    : primaryClaims.map(
        (claim) => ports.catalog.describeClaimTitle?.(claim, { floatingTerminalLabel }) ?? null
      )

  secondaryEntries.forEach((entry, index) => {
    const described = tabWindowTitle(state, ports, entry.windowKey)?.trim() || titles[index]?.trim()
    windows.push({
      windowKey: entry.windowKey,
      kind: entry.primary.kind === 'group' ? 'tab' : entry.primary.kind,
      title: formatOwnedWindowClaimsTitle(
        described || fallbackTitleForClaim(entry.primary),
        entry.claims
      ),
      focused: ports.windows.isFocused?.(entry.windowKey) === true,
      claims: entry.claims,
      view: state.viewsByWindow.get(entry.windowKey) ?? EMPTY_VIEW,
      live: ports.windows.isLive(entry.windowKey)
    })
  })
  return { windows, claims: snapshot.claims, ownerByWorkspace: snapshot.ownerByWorkspace }
}

/** A window's view; main's comes from the catalog, since main holds no claims (D3). */
export function windowViewOf(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): WindowOwnershipView {
  if (windowKey === MAIN_WINDOW_KEY) {
    return {
      activeWorkspace: ports.catalog.getMainActiveWorkspace(),
      activeRepoId: ports.catalog.getMainActiveRepoId()
    }
  }
  return state.viewsByWindow.get(windowKey) ?? EMPTY_VIEW
}
