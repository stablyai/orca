import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims
} from '../../../shared/window-ownership/window-claims'
import type { ClaimResult } from '../../../shared/window-ownership/window-ownership-contracts'
import { desiredOwners } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { runReleaseWindowClaims } from './window-ownership-close-release'

/** Only bot and workspace claims have a checked landing; any other kind never counts as landing in Main. */
function landsInMain(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windows: readonly WindowClaims[],
  item: WindowClaim
): boolean {
  const row =
    item.kind === 'bot'
      ? { id: item.homeWorkspaceKey, hostId: item.hostId }
      : item.kind === 'workspace'
        ? { id: item.workspaceKey, hostId: item.hostId }
        : null
  if (!row) {
    return false
  }
  // Same resolver as botReleaseOwnerByHome, against the roots these windows would commit with.
  const owner = desiredOwners(windows, [row], state.computeRootsForClaims(ports, windows)).get(
    workspaceIdentityOf(row.hostId, row.id)
  )
  return owner === undefined || owner === MAIN_WINDOW_KEY
}

const RELEASED: ClaimResult = { ok: true, windowKey: MAIN_WINDOW_KEY }
const REFUSED: ClaimResult = { ok: false, code: 'target_failed' }

/** With `toMain`, release only if that lands `item` in Main; an enclosing window still holding it refuses with no change. */
export async function runRelease(
  params: Parameters<typeof runReleaseWindowClaims>[0] & { readonly toMain?: boolean }
): Promise<ClaimResult> {
  const { state, ports, windowKey, item } = params
  if (!params.toMain || !item) {
    return (await runReleaseWindowClaims(params)) ? RELEASED : { ok: false, code: 'commit_failed' }
  }
  // Tab-window (group) releases commit without refuseMutation, so their landing is never checked.
  if (params.groups?.isTabWindow(windowKey)) {
    return REFUSED
  }
  const releasesToMain = (windows: readonly WindowClaims[]): boolean =>
    landsInMain(state, ports, windows, item)
  if (!releasesToMain(releaseWindowClaims(state.currentWindowClaims(), windowKey, item).windows)) {
    return REFUSED
  }
  // The enclosing owner can still change while the source quiesces, so re-check at commit.
  let refusedAtCommit = false
  const released = await runReleaseWindowClaims({
    ...params,
    refuseMutation: (mutation) => (refusedAtCommit = !releasesToMain(mutation.windows))
  })
  if (refusedAtCommit) {
    return REFUSED
  }
  return released ? RELEASED : { ok: false, code: 'commit_failed' }
}
