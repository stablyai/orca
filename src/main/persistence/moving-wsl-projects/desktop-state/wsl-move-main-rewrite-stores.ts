/**
 * The main-process stores a committed WSL move rewrites, in run order: the persisted UI's
 * routing, the local session's focus, then the host partition's seed. Each re-reads the profile,
 * so a run after a crash before its ledger entry finds its own earlier write and changes nothing.
 */
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import type { StorePartsPick } from '../../loading-store/store-parts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  WslMoveCutover,
  WslMoveFocusBeforePause
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import type { Store } from '../../loading-store/store'
import { wslMoveAutomationHostFilterUpdate } from './wsl-move-automation-filter-rewrite'
import {
  registerWslMoveDesktopRewriteStore,
  WSL_MOVE_HOST_SESSION_SEED_STORE_ID
} from './wsl-move-desktop-rewrite-stores'
import { wslMoveRewriteScope, type WslMoveRewriteScope } from './wsl-move-rewrite-scope'
import { withWslMoveSeededViewState } from './wsl-move-seeded-view-state'
import {
  wslMoveHostSessionSeed,
  wslMoveSessionGlobalsPatch
} from '../terminal-state/wsl-move-session-rewrite'
import { rewriteWslMoveUiRouting } from './wsl-move-ui-routing-rewrite'
import { holdWslMoveWindowWrites } from '../quiescence/wsl-move-window-write-hold'

export function flushWslMoveProfile(
  profile: Pick<Store, 'flushPendingOrThrowAsync'>
): Promise<void> {
  return isDesktopCoreOwnerBackend()
    ? profile.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    : profile.flushPendingOrThrowAsync()
}

let flushBeforeReload: (() => Promise<void>) | undefined

export function setWslMoveWindowFlush(flush?: () => Promise<void>): void {
  flushBeforeReload = flush
}

export function flushWslMoveWindows(): Promise<void> | undefined {
  return flushBeforeReload?.()
}

export type WslMoveMainRewriteProfile = Pick<
  Store,
  'getUI' | 'updateUI' | 'getWorkspaceSession' | 'flushPendingOrThrowAsync'
> &
  StorePartsPick<{ sessionSnapshots: 'patchWorkspaceSession' | 'setWorkspaceSession' }>

/**
 * Each of these rewrites state an open window also saves, so it first holds that window's saves;
 * the pass reloads the window once they are on disk (wsl-move-window-write-hold.ts).
 */
export function registerWslMoveMainRewriteStores(profile: WslMoveMainRewriteProfile): void {
  // Resolves once this pass's writes are on disk, not merely scheduled.
  const flush = (): Promise<void> => flushWslMoveWindows() ?? flushWslMoveProfile(profile)
  const windowState = (): WorkspaceSessionState => profile.getWorkspaceSession()
  registerWslMoveDesktopRewriteStore({
    id: 'ui-routing',
    side: 'main',
    windowState,
    run: (context) => {
      holdWslMoveWindowWrites()
      const ui = profile.getUI()
      const automationHostFilter = wslMoveAutomationHostFilterUpdate(
        ui.automationHostFilter,
        context.cutover.manifest.payload.dormantState?.automations?.length ?? 0
      )
      const updates = {
        ...rewriteWslMoveUiRouting(ui, wslMoveRewriteScope(context)),
        ...(automationHostFilter ? { automationHostFilter } : {})
      }
      if (Object.keys(updates).length > 0) {
        profile.updateUI(updates)
      }
    },
    flush
  })
  registerWslMoveDesktopRewriteStore({
    id: 'session-globals',
    side: 'main',
    windowState,
    run: (context) => {
      holdWslMoveWindowWrites()
      applyWslMoveSessionFocus(
        profile,
        wslMoveRewriteScope(context),
        wslMoveSessionGlobalsPatch,
        context.cutover.focusBeforePause
      )
    },
    flush
  })
  registerWslMoveDesktopRewriteStore({
    id: WSL_MOVE_HOST_SESSION_SEED_STORE_ID,
    side: 'main',
    windowState,
    run: (context) => {
      holdWslMoveWindowWrites()
      const seeded = applyWslMoveHostSessionSeed(
        profile,
        context.cutover,
        wslMoveRewriteScope(context),
        new Set(context.cutover.seededHostWorkspaceIds)
      )
      if (seeded.length > 0) {
        // After a commit this is on disk before the flush: a crash may lose the seed, but never
        // revives a closed tab. A late pass records it after the flush.
        context.recordSeededHostWorkspaceIds(seeded)
      }
    },
    flush
  })
}

/**
 * The local session's focus onto the host when it names a moved project, or (undo, given
 * wslMoveReleasedSessionFocusPatch) back here from a released one; true when it wrote.
 * `focusBeforePause`: the focus the move journaled before its pause slept the active workspace,
 * which cleared it; used only while the focus is still clear, so a later choice of the user's wins.
 */
export function applyWslMoveSessionFocus(
  profile: Pick<Store, 'getWorkspaceSession'> &
    StorePartsPick<{ sessionSnapshots: 'patchWorkspaceSession' }>,
  scope: WslMoveRewriteScope,
  focusPatch: (
    session: WorkspaceSessionState,
    scope: WslMoveRewriteScope
  ) => WorkspaceSessionPatch | null = wslMoveSessionGlobalsPatch,
  focusBeforePause?: WslMoveFocusBeforePause
): boolean {
  const session = profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
  const cleared = !session.activeWorktreeId && !session.activeWorkspaceKey
  const patch = focusPatch(
    cleared && focusBeforePause ? { ...session, ...focusBeforePause } : session,
    scope
  )
  if (!patch) {
    return false
  }
  // A move's (or its undo's) one-shot rewrite of focus; no LayoutCommand owns focus.
  profile.parts.sessionSnapshots.patchWorkspaceSession(patch, LOCAL_EXECUTION_HOST_ID)
  return true
}

/** Seeds the host partition with the carried rows of moved workspaces it lacks; returns their ids. */
export function applyWslMoveHostSessionSeed(
  profile: Pick<Store, 'getWorkspaceSession'> &
    StorePartsPick<{ sessionSnapshots: 'setWorkspaceSession' }>,
  cutover: Pick<WslMoveCutover, 'manifest' | 'destinationEnvironmentId'>,
  scope: WslMoveRewriteScope,
  alreadySeeded: ReadonlySet<string>
): string[] {
  const carried = cutover.manifest.payload.dormantState?.workspaceSession
  if (!carried) {
    return []
  }
  const hostId = scope.destinationHostId
  const existing = profile.getWorkspaceSession(hostId)
  const seed = wslMoveHostSessionSeed(carried, existing, scope, alreadySeeded)
  if (!seed) {
    return []
  }
  const seededIds = new Set(seed.workspaceIds)
  const next =
    withWslMoveSeededViewState(
      seed.session,
      profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID),
      { ...scope, destinationEnvironmentId: cutover.destinationEnvironmentId },
      seededIds
    ) ?? seed.session
  // A move's one-shot seed; layout commands refuse runtime hosts.
  profile.parts.sessionSnapshots.setWorkspaceSession(next, hostId)
  return [...seededIds]
}
