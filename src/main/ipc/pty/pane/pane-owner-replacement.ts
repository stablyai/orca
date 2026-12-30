import { parseWslDistroHold } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { OptionalStorePartsPick } from '../../../persistence/loading-store/store-parts'
import { paneSessionPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { Store } from '../../../persistence/loading-store/store'
import type { PersistPtyBindingArgs } from '../../../persistence/loading-store/terminal-bindings/pty-binding-persistence'
import type { PtySpawnIpcDeps } from '../spawn/spawn-types'
import type { ReplacedPaneOwner } from './replaced-pane-owner'
import { ptyIncarnationById } from '../../../providers/pty/ownership-state'
import { forgetTerminalPaneAccount } from '../../../pty/pane/terminal-pane-account-registry'
import { resolveStablePaneOwner } from './stable-owner'

/** Caller holds the pane's spawn reservation, so no other spawn can claim the pane meanwhile. */
export async function stopReplacedPaneOwner(
  deps: Pick<PtySpawnIpcDeps, 'runtime' | 'store' | 'stopReplacedPty'>,
  args: {
    replacesPtyId: string
    validateAttach: (id: string) => void
    paneKey: string | null
    worktreeId: string | undefined
    connectionId: string | null | undefined
    resumesAgent?: boolean
  }
): Promise<ReplacedPaneOwner> {
  const owner = resolveStablePaneOwner(
    deps.runtime,
    deps.store,
    args.paneKey,
    args.worktreeId,
    args.connectionId
  )
  if (owner && owner.ptyId !== args.replacesPtyId) {
    throw new Error('terminal_pane_owner_changed')
  }
  const validateOwner = () => args.validateAttach(args.replacesPtyId)
  validateOwner()
  await deps.stopReplacedPty(args.replacesPtyId, { resumesAgent: args.resumesAgent, validateOwner })
  const pane = args.paneKey ? parsePaneKey(args.paneKey) : null
  return {
    ptyId: args.replacesPtyId,
    pane:
      pane && args.worktreeId
        ? {
            worktreeId: args.worktreeId,
            tabId: pane.tabId,
            leafId: pane.leafId,
            hostId: paneSessionPartition(args.worktreeId, args.connectionId)
          }
        : null
  }
}

/** Swap inside the durable mutation: accept the stopped ID or a renderer-cleared leaf; another owner wins. */
export function swapReplacedPaneBinding(
  store: Store,
  binding: PersistPtyBindingArgs,
  replaced: ReplacedPaneOwner,
  hostId: string | undefined
): () => PersistPtyBindingArgs | null {
  return () => {
    const bound =
      store.getWorkspaceSession(hostId).terminalLayoutsByTabId?.[binding.tabId]?.ptyIdsByLeafId?.[
        binding.leafId
      ]
    // Unbound is ok: the renderer's pre-connect clear can withdraw it (split tab).
    if (bound !== undefined && bound !== replaced.ptyId) {
      return null
    }
    return replaced.dropsIncarnation ? { ...binding, dropsIncarnation: true } : binding
  }
}

/** Clears a stopped id's binding and keeps the pane; false when another owner took the pane.
 *  A store that saves no bindings has none to clear. */
export async function retireReplacedPaneBinding(
  store: OptionalStorePartsPick<{ ptyBindings: 'retirePtyBinding' }> | null | undefined,
  replaced: ReplacedPaneOwner & {
    pane: NonNullable<ReplacedPaneOwner['pane']>
    /** Also fence on the saved incarnation, for an id the host reported absent rather than stopped. */
    absenceFence?: { incarnationId: string | undefined }
  }
): Promise<boolean> {
  const { hostId, ...pane } = replaced.pane
  return (
    (await store?.parts?.ptyBindings?.retirePtyBinding?.(
      { ...pane, ptyId: replaced.ptyId },
      hostId,
      replaced.absenceFence
    )) ?? true
  )
}

export function forgetSwapAccount(owner: ReplacedPaneOwner | null | undefined): void {
  if (owner?.dropsIncarnation && !ptyIncarnationById.has(owner.ptyId)) {
    forgetTerminalPaneAccount(owner.ptyId)
  }
}

/** A start refused before anything ran keeps an absent terminal's binding: it leads to the saved text. */
export async function releaseBindingOfFailedStart(
  store: Store | undefined,
  replaced: ReplacedPaneOwner,
  failure: { providerReached: boolean; error: unknown }
): Promise<void> {
  // The provider's own stopped-distro hold also refuses before it starts anything.
  const mayHaveRun =
    failure.providerReached &&
    !(failure.error instanceof Error && parseWslDistroHold(failure.error.message))
  if (mayHaveRun || !replaced.dropsIncarnation) {
    await releaseStoppedPaneBinding(store, replaced)
    forgetSwapAccount(replaced)
  }
}

/** Best effort: a failed replacement must not leave the stopped id bound for the remount to reattach. */
async function releaseStoppedPaneBinding(
  store: Store | undefined,
  replaced: ReplacedPaneOwner
): Promise<void> {
  if (!store || !replaced.pane) {
    return
  }
  try {
    await retireReplacedPaneBinding(store, { ...replaced, pane: replaced.pane })
  } catch (error) {
    console.warn('[pty] could not clear the stopped pane binding after a failed restart:', error)
  }
}
