import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { Store } from '../persistence/loading-store/store'
import { ptyIncarnationById, ptyOwnership } from '../providers/pty/ownership-state'
import type { IPtyProvider } from '../providers/pty/provider-contract'
import { localProvider } from '../providers/pty/registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { PtyRegistryPart } from '../runtime/terminal/lifecycle/pty-registry-part'

export type BackendAdoptedPtyHooks = {
  admitOwnership: (
    registry: Pick<PtyRegistryPart, 'assertPtyRegistrationAllowed'>,
    result: { id: string; incarnationId: string; isReattach: true }
  ) => void
  resolveSavedPaneOwner: (
    store: Store | undefined,
    paneKey: string,
    worktreeId: string,
    connectionId: string | null | undefined
  ) => { tabId: string; ptyId: string; incarnationId?: string } | null
}

/** Adopts surviving daemon terminals after a backend restart once shell and window ownership are proven. */
export class BackendAdoptedPtys {
  private readonly waiting = new Map<string, { shell: string; provider: IPtyProvider }>()
  private readonly logged = new Set<string>()
  private windowsSettled = false
  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly store: Store | undefined,
    private readonly hooks: BackendAdoptedPtyHooks,
    private readonly isHeldBy: (id: string, windowKey: string) => boolean
  ) {}
  noteAttached(id: string, incarnationId: string | undefined, provider: IPtyProvider): void {
    if (!incarnationId) {
      this.logOnce('missing-incarnation', id)
      return
    }
    this.waiting.set(id, { shell: incarnationId, provider })
    this.record(id)
  }
  noteWindowsSettled = (): void => {
    this.windowsSettled = true
    this.recordAll()
  }
  recordAll = (): void => this.waiting.forEach((_v, id) => this.record(id))
  record(id: string): void {
    const entry = this.waiting.get(id)
    if (!entry || !this.windowsSettled) {
      return
    }
    if (ptyOwnership.has(id) || ptyIncarnationById.has(id)) {
      this.waiting.delete(id)
      this.logOnce('already-owned', id)
      return
    }
    const { parts } = this.runtime
    const { windowOwnership } = parts.window
    const pty = this.runtime.parts.records.ptyRecordOf(id)
    const live =
      pty?.connected &&
      pty.connectionId === null &&
      pty.incarnationId === entry.shell &&
      entry.provider === localProvider &&
      localProvider.hasPty?.(id) === true
    const paneKey = live ? parts.records.paneOfPty(pty).paneKey : null
    const saved =
      live && paneKey
        ? this.hooks.resolveSavedPaneOwner(this.store, paneKey, pty.worktreeId, null)
        : null
    if (!live || !saved || saved.ptyId !== id || saved.incarnationId !== entry.shell) {
      this.waiting.delete(id)
      this.logOnce(
        !live ? 'not-live' : saved?.incarnationId ? 'shell-mismatch' : 'no-saved-shell',
        id
      )
      return
    }
    const ws =
      windowOwnership.workspaceOfPty(id) ??
      parts.catalog.resolveWorkspaceIdentity(pty.worktreeId, { connectionId: null })
    if (!this.isHeldBy(id, windowOwnership.groups.ownerOfTab(ws, saved.tabId) || MAIN_WINDOW_KEY)) {
      return this.logOnce('awaiting-holder', id)
    }
    this.waiting.delete(id)
    try {
      this.hooks.admitOwnership(parts.registry, {
        id,
        incarnationId: entry.shell,
        isReattach: true
      })
      this.logOnce('adopted', id)
    } catch {
      this.logOnce('admit-refused', id)
    }
  }
  dispose(): void {
    this.waiting.clear()
    this.logged.clear()
  }
  private logOnce(reason: string, id: string): void {
    if (!this.logged.has(reason)) {
      this.logged.add(reason)
      console.info(`[backend-adopted-ptys] ${reason} (first: ${id})`)
    }
  }
}
