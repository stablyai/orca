import type { RuntimeSyncWindowGraph } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  canonicalExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isNativeSessionFocusId } from '../../../shared/workspace-layout/selected-native-session-id'

type Publication = {
  windowId: number
  generation: string
  ids: ReadonlyMap<string, string | null>
  folders: ReadonlyMap<string, string>
  hosts: ReadonlyMap<string, ExecutionHostId>
}

/** A chat served by another host than its workspace; a paired server may still serve an ssh one. */
function contradictsWorkspaceHost(chatHost: string | undefined, workspaceHost: string | undefined) {
  const chat = parseExecutionHostId(chatHost)
  const workspace = parseExecutionHostId(workspaceHost)
  return (
    !!chat &&
    !!workspace &&
    canonicalExecutionHostId(chat.id) !== canonicalExecutionHostId(workspace.id) &&
    !(workspace.kind === 'ssh' && chat.kind === 'runtime')
  )
}

export class DesktopSessionFocus {
  private publication: Publication | undefined
  private readonly listeners = new Set<() => void>()

  read(
    worktreeId: string,
    isCurrentPublisher: (windowId: number, generation: string) => boolean,
    workspaceHost?: ExecutionHostId
  ): string | null | undefined {
    return this.currentFor(worktreeId, isCurrentPublisher, workspaceHost)?.ids.get(worktreeId)
  }

  readFolder(
    worktreeId: string,
    isCurrentPublisher: (windowId: number, generation: string) => boolean,
    workspaceHost?: ExecutionHostId
  ): string | undefined {
    return this.currentFor(worktreeId, isCurrentPublisher, workspaceHost)?.folders.get(worktreeId)
  }

  isReadable(isCurrentPublisher: (windowId: number, generation: string) => boolean): boolean {
    return !!this.current(isCurrentPublisher)
  }

  private current(
    isCurrentPublisher: (windowId: number, generation: string) => boolean
  ): Publication | undefined {
    const focus = this.publication
    return focus && isCurrentPublisher(focus.windowId, focus.generation) ? focus : undefined
  }

  /** The current publication unless its chat for this workspace runs on another host. */
  private currentFor(
    worktreeId: string,
    isCurrentPublisher: (windowId: number, generation: string) => boolean,
    workspaceHost: ExecutionHostId | undefined
  ): Publication | undefined {
    const focus = this.current(isCurrentPublisher)
    return focus && !contradictsWorkspaceHost(focus.hosts.get(worktreeId), workspaceHost)
      ? focus
      : undefined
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
    folders: RuntimeSyncWindowGraph['activeSessionFoldersByWorkspace'],
    hosts: RuntimeSyncWindowGraph['activeSessionHostsByWorkspace']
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
      folders: new Map(Object.entries(folders ?? {})),
      hosts: new Map(Object.entries(hosts ?? {}))
    }
    this.publication = next
    if (
      previous?.windowId !== next?.windowId ||
      previous?.generation !== next?.generation ||
      JSON.stringify([...(previous?.ids ?? [])]) !== JSON.stringify([...(next?.ids ?? [])]) ||
      JSON.stringify([...(previous?.folders ?? [])]) !==
        JSON.stringify([...(next?.folders ?? [])]) ||
      JSON.stringify([...(previous?.hosts ?? [])]) !== JSON.stringify([...(next?.hosts ?? [])])
    ) {
      this.notify()
      return true
    }
    return false
  }
}
