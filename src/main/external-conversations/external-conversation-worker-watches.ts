// Reverse indexes, in-flight dirty tracking, and per-PTY exit subscriptions for worker events.
import type {
  ConversationWorkerWatch,
  ConversationWorkersEventHandlers
} from './external-conversation-workers-contract'

export type DirtyWorkerKeys = { panes: Set<string>; chats: Set<string>; hosts: Set<string> }

export class ConversationWorkerWatchIndex {
  readonly panes = new Map<string, Set<string>>()
  readonly chats = new Map<string, Set<string>>()
  readonly ptys = new Map<string, Set<string>>()
  readonly remoteHosts = new Map<string, Set<string>>()
  readonly remotePollPanes = new Set<string>()
  private readonly ptyExitUnsubs = new Map<string, () => void>()
  private inFlightDirty: DirtyWorkerKeys | null = null

  constructor(
    private readonly subscribePtyExit:
      | ((ptyId: string, onExit: () => void) => () => void)
      | undefined,
    private readonly onPtyExited: (creatorPaneKeys: ReadonlySet<string> | undefined) => void
  ) {}

  beginRead(): DirtyWorkerKeys {
    return (this.inFlightDirty = { panes: new Set(), chats: new Set(), hosts: new Set() })
  }

  endRead(dirty: DirtyWorkerKeys): void {
    if (this.inFlightDirty === dirty) {
      this.inFlightDirty = null
    }
  }

  handlers(
    onSessionWorkersChanged: (sessionId: string) => void,
    checkAffected: (panes: ReadonlySet<string> | undefined, reason: 'event' | 'reconnect') => void
  ): ConversationWorkersEventHandlers {
    const touch =
      (
        bucket: keyof DirtyWorkerKeys,
        index: Map<string, Set<string>>,
        reason: 'event' | 'reconnect'
      ) =>
      (k: string) => {
        this.inFlightDirty?.[bucket].add(k)
        checkAffected(index.get(k), reason)
      }
    return {
      onSessionWorkersChanged,
      onPaneChanged: touch('panes', this.panes, 'event'),
      onChatSessionChanged: touch('chats', this.chats, 'event'),
      onRemoteHostReconnected: touch('hosts', this.remoteHosts, 'reconnect'),
      noteDirtyPane: (k) => this.inFlightDirty?.panes.add(k),
      noteDirtyChatSession: (k) => this.inFlightDirty?.chats.add(k),
      isReading: () => this.inFlightDirty !== null,
      isWatchingPane: (k) => this.panes.has(k),
      isWatchingChatSession: (k) => this.chats.has(k)
    }
  }

  update(
    creatorPaneKey: string,
    previous: ConversationWorkerWatch | undefined,
    next: ConversationWorkerWatch
  ): void {
    const pairs = [
      [this.panes, previous?.paneKeys, next.paneKeys],
      [this.chats, previous?.chatSessionIds, next.chatSessionIds],
      [this.ptys, previous?.ptyIds, next.ptyIds],
      [this.remoteHosts, previous?.remoteHostIds, next.remoteHostIds]
    ] as const
    for (const [index, prevKeys, nextKeys] of pairs) {
      for (const k of prevKeys ?? []) {
        const set = index.get(k)
        if (set && set.delete(creatorPaneKey) && set.size === 0) {
          index.delete(k)
        }
      }
      for (const k of nextKeys) {
        ;(index.get(k) ?? index.set(k, new Set()).get(k)!).add(creatorPaneKey)
      }
    }
    this.remotePollPanes[next.needsRemotePoll ? 'add' : 'delete'](creatorPaneKey)
    this.syncPtySubscriptions()
  }

  clear(): void {
    this.inFlightDirty = null
    this.ptyExitUnsubs.forEach((unsub) => unsub())
    this.ptyExitUnsubs.clear()
    ;[this.panes, this.chats, this.ptys, this.remoteHosts].forEach((m) => m.clear())
    this.remotePollPanes.clear()
  }

  private syncPtySubscriptions(): void {
    for (const [ptyId, unsub] of this.ptyExitUnsubs) {
      if (!this.ptys.has(ptyId)) {
        this.ptyExitUnsubs.delete(ptyId)
        unsub()
      }
    }
    if (!this.subscribePtyExit) {
      return
    }
    for (const ptyId of this.ptys.keys()) {
      if (this.ptyExitUnsubs.has(ptyId)) {
        continue
      }
      let syncExit = false
      let registered = false
      const unsub = this.subscribePtyExit(ptyId, () => {
        syncExit ||= !registered
        this.onPtyExited(this.ptys.get(ptyId))
      })
      registered = true
      if (syncExit) {
        unsub()
      } else {
        this.ptyExitUnsubs.set(ptyId, unsub)
      }
    }
  }
}

export const watchTouched = (watch: ConversationWorkerWatch | undefined, dirty: DirtyWorkerKeys) =>
  Boolean(
    watch &&
    ([...watch.paneKeys].some((k) => dirty.panes.has(k)) ||
      [...watch.chatSessionIds].some((k) => dirty.chats.has(k)) ||
      [...watch.remoteHostIds].some((k) => dirty.hosts.has(k)))
  )
