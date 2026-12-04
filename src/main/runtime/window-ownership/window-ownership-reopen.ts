import { MAIN_WINDOW_KEY, type WindowClaim } from '../../../shared/window-ownership/window-claims'
import type {
  ClaimResult,
  ClaimTarget,
  ClosedWindowRecord,
  TabClaimItem,
  WindowBoundsRect
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export async function runFocusWindowOrReopenMain(
  ports: WindowOwnershipPorts,
  windowKey: string
): Promise<boolean> {
  if (ports.windows.isLive(windowKey) && ports.windows.focusWindow(windowKey, 'focus')) {
    return true
  }
  if (windowKey === MAIN_WINDOW_KEY && ports.windows.openMainWindow) {
    const opened = await Promise.resolve(ports.windows.openMainWindow())
    if (opened) {
      ports.windows.focusWindow(MAIN_WINDOW_KEY, 'focus')
      return true
    }
  }
  return false
}

export async function runReopenLastClosedWindow(params: {
  readonly state: WindowOwnershipState
  readonly expectedWindowKey?: string
  readonly claim: (
    item: WindowClaim,
    target: ClaimTarget,
    bounds?: WindowBoundsRect | null
  ) => Promise<ClaimResult>
  /** Pops a tab out (or into an existing tab window); absent until tab windows can be claimed. */
  readonly claimTab?: (
    item: TabClaimItem,
    target: ClaimTarget,
    bounds?: WindowBoundsRect | null
  ) => Promise<ClaimResult>
}): Promise<ClaimResult | null> {
  const { state, expectedWindowKey, claim, claimTab } = params
  const record = state.takeLastClosedWindow(expectedWindowKey)
  const primary = record?.claims[0]
  if (!record || !primary) {
    return null
  }
  if (record.kind === 'tab') {
    return reopenTabWindow(record, claimTab)
  }
  const firstResult = await claim(primary, 'new-window', record.bounds)
  if (!firstResult.ok) {
    if (firstResult.code === 'busy' && state.lastClosedWindow === null) {
      state.lastClosedWindow = record
      state.notifyStateChanged()
    }
    return firstResult
  }
  for (const extraClaim of record.claims.slice(1)) {
    const extraResult = await claim(extraClaim, { windowKey: firstResult.windowKey })
    if (!extraResult.ok && extraResult.code === 'invalid_target') {
      await claim(extraClaim, 'new-window')
    }
  }
  return firstResult
}

/** Pop the closed window's tabs that still exist out again, as one group (its groups may have merged back). */
async function reopenTabWindow(
  record: ClosedWindowRecord,
  claimTab:
    | ((
        item: TabClaimItem,
        target: ClaimTarget,
        bounds?: WindowBoundsRect | null
      ) => Promise<ClaimResult>)
    | undefined
): Promise<ClaimResult | null> {
  const primary = record.claims[0]
  if (!claimTab || primary?.kind !== 'group') {
    return null
  }
  const itemOf = (tabId: string): TabClaimItem => ({
    kind: 'tab',
    hostId: primary.hostId,
    workspaceKey: primary.workspaceKey,
    tabId
  })
  let opened: ClaimResult | null = null
  for (const tabId of record.tabIds ?? []) {
    if (opened?.ok) {
      await claimTab(itemOf(tabId), { windowKey: opened.windowKey })
      continue
    }
    const result = await claimTab(itemOf(tabId), 'new-window', record.bounds)
    // A closed tab is skipped; any other refusal ends the reopen.
    if (!result.ok && result.code !== 'item_not_found') {
      return result
    }
    opened = result
  }
  return opened
}
