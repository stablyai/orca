import type { RuntimeSyncWindowGraph } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { DesktopSessionFocus } from './desktop-session-focus'
import type { WindowGraphAuthority } from './window-graph-authority'

export class DesktopSessionFocusRuntime {
  private readonly desktopSessionFocus = new DesktopSessionFocus()

  constructor(private readonly authority: WindowGraphAuthority) {}

  readActiveSessionId(worktreeId: string): string | null | undefined {
    return this.desktopSessionFocus.read(worktreeId, {
      ready: this.authority.status === 'ready',
      windowId: this.authority.windowId,
      generation: this.authority.rendererGeneration
    })
  }

  onActiveSessionChanged(listener: () => void): () => void {
    return this.desktopSessionFocus.subscribe(listener)
  }

  notify(): void {
    this.desktopSessionFocus.notify()
  }

  commitRendererFocus(
    windowId: number,
    generation: string | null | undefined,
    graph: RuntimeSyncWindowGraph
  ): void {
    this.desktopSessionFocus.publish(windowId, generation, graph.activeSessionIdsByWorkspace)
  }
}
