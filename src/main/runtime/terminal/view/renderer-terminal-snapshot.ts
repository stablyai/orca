import { OrcaRuntimeWithRestoreLivePairedRendererSessionOwnedMobileTerminals } from '../../session-tabs/restoration/renderer-session-terminal-rescue'
import type {
  RuntimeLeafRecord,
  RuntimeTerminalBufferSnapshot
} from '../records/runtime-terminal-state-records'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'

export abstract class OrcaRuntimeWithWaitForLeafPtyId extends OrcaRuntimeWithRestoreLivePairedRendererSessionOwnedMobileTerminals {
  protected abstract issueHandle(leaf: RuntimeLeafRecord): string

  // Wait for pre-spawn subscriptions to gain a PTY so phone-fit can attach instead of ending on bare history.
  waitForLeafPtyId(handle: string, timeoutMs = 10_000, signal?: AbortSignal): Promise<string> {
    const leaf = this.resolveLeafForHandle(handle)
    if (leaf?.ptyId) {
      return Promise.resolve(leaf.ptyId)
    }

    // First PTY binding invalidates pre-spawn handles; retain pane coordinates for subsequent lookup.
    const record = this.handles.get(handle)
    const savedTabId = record?.tabId ?? null
    const savedLeafId = record?.leafId ?? null

    return new Promise<string>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      let check: () => void = () => {}
      const cleanup = (): void => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        const idx = this.graphSyncCallbacks.indexOf(check)
        if (idx !== -1) {
          this.graphSyncCallbacks.splice(idx, 1)
        }
        signal?.removeEventListener('abort', onAbort)
      }
      const finish = (ptyId: string): void => {
        cleanup()
        resolve(ptyId)
      }
      const fail = (error: Error): void => {
        cleanup()
        reject(error)
      }
      const onAbort = (): void => {
        fail(new Error('request_aborted'))
      }
      if (signal?.aborted) {
        reject(new Error('request_aborted'))
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        fail(new Error('Timed out waiting for PTY to spawn'))
      }, timeoutMs)

      check = (): void => {
        let ptyId = this.resolveLeafForHandle(handle)?.ptyId
        // Fall back to captured coordinates after the pre-spawn handle invalidates.
        if (!ptyId && savedTabId && savedLeafId) {
          const directLeaf = this.leaves.get(this.getLeafKey(savedTabId, savedLeafId))
          ptyId = directLeaf?.ptyId ?? null
        }
        if (ptyId) {
          finish(ptyId)
        }
      }
      this.graphSyncCallbacks.push(check)
      check()
    })
  }

  // Why: never-mounted tabs have no PTY or snapshot; synthetic handles need the ptyId to mount the exact owning tab.
  requestRendererTerminalTabMount(handle: string): boolean {
    const record = this.handles.get(handle)
    if (!record?.worktreeId) {
      return false
    }
    const tabId = record.tabId.startsWith('pty:') ? undefined : record.tabId
    const ptyId = record.ptyId ?? undefined
    if (!tabId && !ptyId) {
      return false
    }
    // A teammate's own terminal mounts in no window; subscribe keeps its headless snapshot.
    const pty = ptyId ? this.ptysById.get(ptyId) : undefined
    if (!windowOwns(pty ? pty.worktreeId : record.worktreeId)) {
      return false
    }
    const windowId = this.getAvailableAuthoritativeWindowId()
    // No authoritative window, or a send that throws in teardown: subscribe keeps its empty-snapshot fallback.
    try {
      return (
        windowId !== null &&
        getRuntimeDesktopSurface().sendToWindow(windowId, 'terminal:requestTabMount', {
          worktreeId: record.worktreeId,
          ...(tabId ? { tabId } : {}),
          ...(ptyId ? { ptyId } : {})
        })
      )
    } catch {
      return false
    }
  }

  getRendererTerminalSerializerGeneration(ptyId: string): number {
    return this.ptyController?.getRendererSerializerGeneration?.(ptyId) ?? 0
  }

  getRendererTerminalSerializerGenerationForHandle(handle: string): number {
    const ptyId = this.handles.get(handle)?.ptyId
    return ptyId ? this.getRendererTerminalSerializerGeneration(ptyId) : 0
  }

  replaceHeadlessTerminalFromRendererSnapshotForRecovery(
    ptyId: string,
    snapshot: RuntimeTerminalBufferSnapshot,
    trailingOutput: { data: string; seq: number }[] = []
  ): void {
    if (
      !snapshot.data ||
      (snapshot.seq !== undefined && snapshot.seq > this.getPtyOutputSequence(ptyId))
    ) {
      return
    }
    // Why: a redraw byte can create a suffix-only model before the renderer settles; replace it with the exact snapshot already sent mobile.
    this.providerSnapshotPreferredPtys.add(ptyId)
    this.disposeHeadlessTerminal(ptyId)
    this.seedHeadlessTerminal(
      ptyId,
      snapshot.data,
      { cols: snapshot.cols, rows: snapshot.rows },
      {
        cwd: snapshot.cwd,
        oscLinks: snapshot.oscLinks,
        seq: snapshot.seq,
        pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi,
        kittyKeyboardFlags: snapshot.seq === undefined ? undefined : snapshot.kittyKeyboardFlags
      }
    )
    // Why: a hidden pane answers at its own size; later bytes paint the PTY grid.
    const ptyGrid = this.getTerminalSize(ptyId)
    if (ptyGrid) {
      this.resizeHeadlessTerminal(ptyId, ptyGrid.cols, ptyGrid.rows)
    }
    for (const chunk of trailingOutput) {
      this.trackHeadlessTerminalData(ptyId, chunk.data, chunk.seq)
    }
    // The seed's write chain owns subsequent live bytes; suppress on-data hydration from replacing this known-good seed.
    this.headlessHydrationState.set(ptyId, 'done')
  }

  waitForRendererTerminalSerializer(
    ptyId: string,
    afterGeneration: number,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<boolean> {
    return (
      this.ptyController?.waitForRendererSerializer?.(ptyId, afterGeneration, timeoutMs, signal) ??
      Promise.resolve(false)
    )
  }

  // Issue handles only after PTY connection; pre-spawn handles invalidate on the next graph sync.
  protected resolveHandleForTab(tabId: string): string | null {
    for (const leaf of this.leaves.values()) {
      if (leaf.tabId === tabId && leaf.ptyId !== null) {
        return this.issueHandle(leaf)
      }
    }
    return null
  }
}
