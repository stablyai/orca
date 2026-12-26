import type { RuntimeSyncWindowGraph } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { DesktopSessionFocus } from './desktop-session-focus'
import type { WindowGraphAuthority } from './window-graph-authority'

export class DesktopSessionFocusRuntime {
  private readonly desktopSessionFocus = new DesktopSessionFocus()

  constructor(private readonly authority: WindowGraphAuthority) {}

  readActiveSessionId(
    worktreeId: string,
    workspaceHost?: ExecutionHostId
  ): string | null | undefined {
    return this.desktopSessionFocus.read(worktreeId, this.isReadyFocusPublisher, workspaceHost)
  }

  readActiveSessionFolder(worktreeId: string, workspaceHost?: ExecutionHostId): string | undefined {
    return this.desktopSessionFocus.readFolder(
      worktreeId,
      this.isReadyFocusPublisher,
      workspaceHost
    )
  }

  /** The publishing window itself, not the authoritative one: authority can move to a pop-out. */
  private readonly isReadyFocusPublisher = (windowId: number, generation: string): boolean =>
    this.authority.status === 'ready' &&
    this.authority.publishers.isCurrentPublisher(windowId, generation)

  onActiveSessionChanged(listener: () => void): () => void {
    return this.desktopSessionFocus.subscribe(listener)
  }

  notify(): void {
    this.desktopSessionFocus.notify()
  }

  /** Notifies once the step that produced `result` changed which window is ready. */
  afterChange<T>(result: T): T {
    this.desktopSessionFocus.notify()
    return result
  }

  isReadable(): boolean {
    return this.desktopSessionFocus.isReadable(this.isReadyFocusPublisher)
  }
  commitRendererFocus(
    windowId: number,
    generation: string | null | undefined,
    graph: RuntimeSyncWindowGraph,
    wasReadable: boolean
  ): void {
    const notified = this.desktopSessionFocus.publish(
      windowId,
      generation,
      graph.activeSessionIdsByWorkspace,
      graph.activeSessionFoldersByWorkspace,
      graph.activeSessionHostsByWorkspace
    )
    // A generation-less reinstall by main can make the kept selection readable again without publishing.
    if (!notified && !wasReadable && this.isReadable()) {
      this.desktopSessionFocus.notify()
    }
  }
}
