import type { RuntimeSyncWindowGraph } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { DesktopSessionFocus } from './desktop-session-focus'
import { OrcaRuntimeWithAttachWindow } from './session-graph-promotion'

export abstract class OrcaRuntimeWithDesktopSessionFocus extends OrcaRuntimeWithAttachWindow {
  protected readonly desktopSessionFocus = new DesktopSessionFocus()

  readActiveSessionId(worktreeId: string): string | null | undefined {
    return this.desktopSessionFocus.read(worktreeId, this.isReadyFocusPublisher)
  }

  readActiveSessionFolder(worktreeId: string): string | undefined {
    return this.desktopSessionFocus.readFolder(worktreeId, this.isReadyFocusPublisher)
  }

  /** The publishing window itself, not the authoritative one: authority can move to a pop-out. */
  private readonly isReadyFocusPublisher = (windowId: number, generation: string): boolean =>
    this.graphStatus === 'ready' && this.windowPublishers.isCurrentPublisher(windowId, generation)

  onActiveSessionChanged(listener: () => void): () => void {
    return this.desktopSessionFocus.subscribe(listener)
  }

  /** Notifies once the step that produced `result` changed which window is ready. */
  protected afterFocusChange<T>(result: T): T {
    this.desktopSessionFocus.notify()
    return result
  }

  protected commitRendererFocus(
    windowId: number,
    generation: string | null | undefined,
    graph: RuntimeSyncWindowGraph
  ): void {
    this.desktopSessionFocus.publish(
      windowId,
      generation,
      graph.activeSessionIdsByWorkspace,
      graph.activeSessionFoldersByWorkspace
    )
  }
}
