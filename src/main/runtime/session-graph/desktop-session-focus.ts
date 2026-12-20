import type { RuntimeSyncWindowGraph } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isNativeSessionFocusId } from '../../../shared/workspace-layout/selected-native-session-id'

type Publication = {
  windowId: number
  generation: string
  ids: ReadonlyMap<string, string | null>
  folders: ReadonlyMap<string, string>
}
export class DesktopSessionFocus {
  private publication: Publication | undefined
  private readonly listeners = new Set<() => void>()

  read(
    worktreeId: string,
    isCurrentPublisher: (windowId: number, generation: string) => boolean
  ): string | null | undefined {
    const focus = this.publication
    return focus && isCurrentPublisher(focus.windowId, focus.generation)
      ? focus.ids.get(worktreeId)
      : undefined
  }

  readFolder(
    worktreeId: string,
    isCurrentPublisher: (windowId: number, generation: string) => boolean
  ): string | undefined {
    const focus = this.publication
    return focus && isCurrentPublisher(focus.windowId, focus.generation)
      ? focus.folders.get(worktreeId)
      : undefined
  }

  isReadable(isCurrentPublisher: (windowId: number, generation: string) => boolean): boolean {
    const focus = this.publication
    return !!focus && isCurrentPublisher(focus.windowId, focus.generation)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  /** Returns whether it notified subscribers. */
  publish(
    windowId: number,
    generation: string | null | undefined,
    ids: RuntimeSyncWindowGraph['activeSessionIdsByWorkspace'],
    folders: RuntimeSyncWindowGraph['activeSessionFoldersByWorkspace']
  ): boolean {
    const previous = this.publication
    // Main's own reinstalls carry no generation, and popped-out windows publish no selection.
    if (typeof generation !== 'string' || (!ids && previous?.windowId !== windowId)) {
      return false
    }
    const next = ids && {
      windowId,
      generation,
      ids: new Map(
        Object.entries(ids).filter(([, id]) => id === null || isNativeSessionFocusId(id))
      ),
      folders: new Map(Object.entries(folders ?? {}))
    }
    this.publication = next
    if (
      previous?.windowId !== next?.windowId ||
      previous?.generation !== next?.generation ||
      JSON.stringify([...(previous?.ids ?? [])]) !== JSON.stringify([...(next?.ids ?? [])]) ||
      JSON.stringify([...(previous?.folders ?? [])]) !== JSON.stringify([...(next?.folders ?? [])])
    ) {
      this.notify()
      return true
    }
    return false
  }
}
