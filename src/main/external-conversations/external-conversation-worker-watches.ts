// Reverse indexes and per-PTY exit subscriptions routing live worker events to affected conversations.
import type { ConversationWorkerWatch } from './external-conversation-workers-contract'

export class ConversationWorkerWatchIndex {
  readonly panes = new Map<string, Set<string>>()
  readonly chats = new Map<string, Set<string>>()
  readonly ptys = new Map<string, Set<string>>()
  readonly remoteHosts = new Map<string, Set<string>>()
  readonly remotePollPanes = new Set<string>()
  private readonly ptyExitUnsubs = new Map<string, () => void>()

  constructor(
    private readonly subscribePtyExit:
      | ((ptyId: string, onExit: () => void) => () => void)
      | undefined,
    private readonly onPtyExited: (creatorPaneKeys: ReadonlySet<string> | undefined) => void
  ) {}

  update(
    creatorPaneKey: string,
    previous: ConversationWorkerWatch | undefined,
    next: ConversationWorkerWatch
  ): void {
    if (previous) {
      removeFromIndex(this.panes, previous.paneKeys, creatorPaneKey)
      removeFromIndex(this.chats, previous.chatSessionIds, creatorPaneKey)
      removeFromIndex(this.ptys, previous.ptyIds, creatorPaneKey)
      removeFromIndex(this.remoteHosts, previous.remoteHostIds, creatorPaneKey)
    }
    addToIndex(this.panes, next.paneKeys, creatorPaneKey)
    addToIndex(this.chats, next.chatSessionIds, creatorPaneKey)
    addToIndex(this.ptys, next.ptyIds, creatorPaneKey)
    addToIndex(this.remoteHosts, next.remoteHostIds, creatorPaneKey)
    if (next.needsRemotePoll) {
      this.remotePollPanes.add(creatorPaneKey)
    } else {
      this.remotePollPanes.delete(creatorPaneKey)
    }
    this.syncPtySubscriptions()
  }

  clear(): void {
    this.ptyExitUnsubs.forEach((unsub) => unsub())
    this.ptyExitUnsubs.clear()
    this.panes.clear()
    this.chats.clear()
    this.ptys.clear()
    this.remoteHosts.clear()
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
      let synchronousExit = false
      let registered = false
      const unsub = this.subscribePtyExit(ptyId, () => {
        if (!registered) {
          synchronousExit = true
        }
        this.onPtyExited(this.ptys.get(ptyId))
      })
      registered = true
      if (synchronousExit) {
        unsub()
      } else {
        this.ptyExitUnsubs.set(ptyId, unsub)
      }
    }
  }
}

function addToIndex(index: Map<string, Set<string>>, keys: ReadonlySet<string>, paneKey: string) {
  for (const key of keys) {
    let panes = index.get(key)
    if (!panes) {
      panes = new Set()
      index.set(key, panes)
    }
    panes.add(paneKey)
  }
}

function removeFromIndex(
  index: Map<string, Set<string>>,
  keys: ReadonlySet<string>,
  paneKey: string
) {
  for (const key of keys) {
    const panes = index.get(key)
    if (!panes) {
      continue
    }
    panes.delete(paneKey)
    if (panes.size === 0) {
      index.delete(key)
    }
  }
}
