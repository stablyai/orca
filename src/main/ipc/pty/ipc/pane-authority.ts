import type { IpcMainInvokeEvent } from 'electron'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { spawnWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getPtyHostBindings } from '../pty-host-bindings'
import { resolveStablePaneOwner } from '../pane/stable-owner-resolution'
import { resolveEarlyPaneKey } from '../pane/spawn-pane-coordinates'
import type { PtySpawnIpcDeps } from './spawn-types'
import type { PtyInputQueue } from '../input-queue'

type PaneAuthorityDeps = Pick<
  PtySpawnIpcDeps,
  'ptyWindowHolders' | 'runtime' | 'store' | 'getLocalPtyProviderStartupPromise'
>
type Pane = Parameters<typeof resolveEarlyPaneKey>[0]

export function mayAttachPty(
  deps: PaneAuthorityDeps,
  event: IpcMainInvokeEvent | undefined,
  id: string,
  pane: Pane
): boolean {
  const holders = deps.ptyWindowHolders
  if (!event || !holders) {
    return true
  }
  if (!holders.resolveSlotForSender(event.sender)) {
    return false
  }
  const ownership = deps.runtime?.windowOwnership
  // Before the first bind, the main delivery slot says nothing about who owns a saved pane.
  if (
    ownership &&
    !ownership.hasPtyBinding(id) &&
    holders.resolveSlot(id) === holders.getDefaultSlot()
  ) {
    const target = spawnWorktreeTarget(pane.worktreeId, pane.connectionId)
    const owner = resolveStablePaneOwner(
      deps.runtime,
      deps.store,
      resolveEarlyPaneKey(pane),
      pane.worktreeId,
      pane.connectionId
    )
    if (target && owner?.ptyId === id) {
      const ws = workspaceIdentityOf(target.hostId, target.id)
      return (
        getPtyHostBindings().windowKeyOfSender?.(event.sender) ===
        ownership.groups.ownerOfTab(ws, owner.tabId)
      )
    }
  }
  return holders.isHoldingOrUnheldFullWindowEvent(event, id)
}

export function captureReplacementAuthority(
  deps: PaneAuthorityDeps,
  event: IpcMainInvokeEvent,
  pane: Pane & { replacesPtyId?: string },
  inputQueue: PtyInputQueue
) {
  const id = pane.replacesPtyId
  if (id === undefined) {
    return
  }
  if (typeof id !== 'string' || !id || !mayAttachPty(deps, event, id, pane)) {
    throw new Error('terminal_pane_owner_changed')
  }
  const slot = deps.ptyWindowHolders?.resolveSlotForSender(event.sender)
  const document = slot?.documentGeneration
  const owner = () =>
    resolveStablePaneOwner(
      deps.runtime,
      deps.store,
      resolveEarlyPaneKey(pane),
      pane.worktreeId,
      pane.connectionId
    )
  const original = owner()
  if (original && original.ptyId !== id) {
    throw new Error('terminal_pane_owner_changed')
  }
  const { current, release } = inputQueue.watchControl(
    id,
    deps.getLocalPtyProviderStartupPromise?.()
  )
  const validate = () => {
    const live = owner()
    if (
      !current() ||
      slot !== deps.ptyWindowHolders?.resolveSlotForSender(event.sender) ||
      document !== slot?.documentGeneration ||
      (live && live.ptyId !== id) ||
      original?.incarnationId !== live?.incarnationId ||
      !mayAttachPty(deps, event, id, pane)
    ) {
      throw new Error('terminal_pane_owner_changed')
    }
  }
  return { validate, release }
}
