import type { TerminalHandleRecord } from '../identity/terminal-handle-records'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'

export type RendererTerminalSerializerHost = {
  getHandleRecord(
    handle: string
  ): Pick<TerminalHandleRecord, 'worktreeId' | 'tabId' | 'ptyId'> | undefined
  getPty(ptyId: string): { worktreeId: string } | undefined
  getAvailableAuthoritativeWindowId(): number | null
  getPtyController(): Pick<
    RuntimePtyController,
    'getRendererSerializerGeneration' | 'waitForRendererSerializer'
  > | null
}

/** Gets a terminal's screen from the window: mounts its tab and waits until the window can serialize it. */
export class RendererTerminalSerializer {
  constructor(private readonly host: RendererTerminalSerializerHost) {}

  // Why: never-mounted tabs have no PTY or snapshot; synthetic handles need the ptyId to mount the exact owning tab.
  requestTabMount(handle: string): boolean {
    const record = this.host.getHandleRecord(handle)
    if (!record?.worktreeId) {
      return false
    }
    const tabId = record.tabId.startsWith('pty:') ? undefined : record.tabId
    const ptyId = record.ptyId ?? undefined
    if (!tabId && !ptyId) {
      return false
    }
    // A teammate's own terminal mounts in no window; subscribe keeps its headless snapshot.
    const pty = ptyId ? this.host.getPty(ptyId) : undefined
    if (!windowOwns(pty ? pty.worktreeId : record.worktreeId)) {
      return false
    }
    const windowId = this.host.getAvailableAuthoritativeWindowId()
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

  getGeneration(ptyId: string): number {
    return this.host.getPtyController()?.getRendererSerializerGeneration?.(ptyId) ?? 0
  }

  getGenerationForHandle(handle: string): number {
    const ptyId = this.host.getHandleRecord(handle)?.ptyId
    return ptyId ? this.getGeneration(ptyId) : 0
  }

  waitUntilReady(
    ptyId: string,
    afterGeneration: number,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<boolean> {
    return (
      this.host
        .getPtyController()
        ?.waitForRendererSerializer?.(ptyId, afterGeneration, timeoutMs, signal) ??
      Promise.resolve(false)
    )
  }
}
