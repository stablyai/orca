import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WindowOwnershipView
} from '../../../shared/window-ownership/window-claims'
import {
  formatWindowClaimsTitle,
  selectWindowTitleClaims
} from '../../../shared/window-ownership/window-claim-title-format'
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

function describeClaimsBatch(
  ports: WindowOwnershipPorts,
  claims: readonly WindowClaim[]
): readonly (string | null)[] {
  if (claims.length === 0) {
    return []
  }
  const floatingTerminalLabel = ports.windows.translateLabel?.('floatingTerminal')
  return ports.catalog.describeClaimTitles
    ? ports.catalog.describeClaimTitles(claims, { floatingTerminalLabel })
    : claims.map(
        (claim) => ports.catalog.describeClaimTitle?.(claim, { floatingTerminalLabel }) ?? null
      )
}

function describeEntriesTitles(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  entries: readonly { readonly windowKey: string; readonly claims: readonly WindowClaim[] }[]
): readonly string[] {
  const tabTitles: (string | null)[] = []
  const claimStarts: number[] = []
  const flatClaims: WindowClaim[] = []
  for (const entry of entries) {
    const tabTitle = tabWindowTitle(state, ports, entry.windowKey)?.trim() || null
    tabTitles.push(tabTitle)
    claimStarts.push(flatClaims.length)
    if (!tabTitle) {
      flatClaims.push(...selectWindowTitleClaims(entry.claims))
    }
  }
  const flatTitles = describeClaimsBatch(ports, flatClaims)
  return entries.map((entry, entryIndex) => {
    const tabTitle = tabTitles[entryIndex]
    if (tabTitle) {
      return tabTitle
    }
    const start = claimStarts[entryIndex]
    return (
      formatWindowClaimsTitle(
        entry.claims,
        (claim, claimIndex) =>
          flatTitles[start + claimIndex]?.trim() || fallbackTitleForClaim(claim),
        { formatOverflow: ports.windows.formatClaimsOverflow }
      ) ?? entry.windowKey
    )
  })
}

export function describeOwnedClaimsTitle(
  ports: WindowOwnershipPorts,
  claims: readonly WindowClaim[]
): string | null {
  const titleClaims = selectWindowTitleClaims(claims)
  if (titleClaims.length === 0) {
    return null
  }
  const titles = describeClaimsBatch(ports, titleClaims)
  return formatWindowClaimsTitle(claims, (_claim, index) => titles[index] ?? null, {
    formatOverflow: ports.windows.formatClaimsOverflow
  })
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
  if (!claims || claims.length === 0) {
    return windowKey
  }
  const tabTitle = tabWindowTitle(state, ports, windowKey)?.trim()
  if (tabTitle) {
    return tabTitle
  }
  const titleClaims = selectWindowTitleClaims(claims)
  const titles = describeClaimsBatch(ports, titleClaims)
  return (
    formatWindowClaimsTitle(
      claims,
      (claim, index) => titles[index]?.trim() || fallbackTitleForClaim(claim),
      { formatOverflow: ports.windows.formatClaimsOverflow }
    ) ?? windowKey
  )
}

/** Resolve all open secondary window titles in one catalog scan (used by title-status cache invalidation). */
export function describeAllOwnedWindowTitles(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts
): Map<string, string> {
  const result = new Map<string, string>()
  const entries: { readonly windowKey: string; readonly claims: readonly WindowClaim[] }[] = []
  for (const [windowKey, claims] of state.claimsByWindow) {
    if (claims.length > 0) {
      entries.push({ windowKey, claims })
    }
  }
  if (entries.length === 0) {
    return result
  }
  const titles = describeEntriesTitles(state, ports, entries)
  entries.forEach((entry, index) => {
    result.set(entry.windowKey, titles[index])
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

  // Resolve every open window title from a single catalog scan instead of scanning per window.
  const titles = describeEntriesTitles(state, ports, secondaryEntries)
  secondaryEntries.forEach((entry, index) => {
    windows.push({
      windowKey: entry.windowKey,
      kind: entry.primary.kind === 'group' ? 'tab' : entry.primary.kind,
      title: titles[index],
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
