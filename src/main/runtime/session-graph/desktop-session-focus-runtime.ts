import type { RuntimeSyncWindowGraph } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { DesktopSessionFocus } from './desktop-session-focus'
import { OrcaRuntimeWithAttachWindow } from './session-graph-promotion'

export abstract class OrcaRuntimeWithDesktopSessionFocus extends OrcaRuntimeWithAttachWindow {
  protected readonly desktopSessionFocus = new DesktopSessionFocus()

  readActiveSessionId(worktreeId: string): string | null | undefined {
    return this.desktopSessionFocus.read(worktreeId, {
      ready: this.graphStatus === 'ready',
      windowId: this.authoritativeWindowId,
      generation: this.rendererGeneration
    })
  }

  onActiveSessionChanged(listener: () => void): () => void {
    return this.desktopSessionFocus.subscribe(listener)
  }

  protected commitRendererFocus(
    windowId: number,
    generation: string | null | undefined,
    graph: RuntimeSyncWindowGraph
  ): void {
    this.desktopSessionFocus.publish(windowId, generation, graph.activeSessionIdsByWorkspace)
  }
}
