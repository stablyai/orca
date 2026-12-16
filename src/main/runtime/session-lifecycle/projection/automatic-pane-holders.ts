import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'

export type AutomaticPaneHolderSnapshot = {
  target: string | null
  ptyAddedVersion?: number
  ptyIds: Set<string>
  paneKeyByPty: Map<string, string>
  sessionByPty: Map<string, string | null>
  holders: Map<string, number>
  holderPaneKeys: Map<string, Set<string>>
}

function addSessionHolder(
  snapshot: AutomaticPaneHolderSnapshot,
  sessionId: string,
  paneKey: string
): void {
  snapshot.holders.set(sessionId, (snapshot.holders.get(sessionId) ?? 0) + 1)
  const keys = snapshot.holderPaneKeys.get(sessionId) ?? new Set<string>()
  keys.add(paneKey)
  snapshot.holderPaneKeys.set(sessionId, keys)
}

function removeSessionHolder(
  snapshot: AutomaticPaneHolderSnapshot,
  sessionId: string,
  paneKey: string | undefined
): void {
  const count = (snapshot.holders.get(sessionId) ?? 0) - 1
  if (count > 0) {
    snapshot.holders.set(sessionId, count)
  } else {
    snapshot.holders.delete(sessionId)
  }
  if (paneKey !== undefined) {
    const keys = snapshot.holderPaneKeys.get(sessionId)
    keys?.delete(paneKey)
    if (keys?.size === 0) {
      snapshot.holderPaneKeys.delete(sessionId)
    }
  }
}

export async function scanAutomaticPaneHolders(
  terminal: AutomaticSwitchTerminalAdapter,
  target: string | null
): Promise<{
  panes: readonly AutomaticSwitchTerminalPane[]
  snapshot: AutomaticPaneHolderSnapshot
}> {
  const ptyAddedVersion = terminal.ptyAddedVersion?.()
  const ptyIds = new Set(terminal.ptyIds?.())
  const panes = await terminal.panes()
  const snapshot: AutomaticPaneHolderSnapshot = {
    target,
    ptyAddedVersion,
    ptyIds,
    paneKeyByPty: new Map(),
    sessionByPty: new Map(),
    holders: new Map(),
    holderPaneKeys: new Map()
  }
  for (const pane of panes) {
    ptyIds.add(pane.pty.ptyId)
    snapshot.paneKeyByPty.set(pane.pty.ptyId, pane.paneKey)
    const id = pane.session?.id ?? null
    snapshot.sessionByPty.set(pane.pty.ptyId, id)
    if (id !== null) {
      addSessionHolder(snapshot, id, pane.paneKey)
    }
  }
  return { panes, snapshot }
}

export function classifySnapshotShared(
  snapshot: AutomaticPaneHolderSnapshot | undefined,
  terminal: AutomaticSwitchTerminalAdapter,
  pane: AutomaticSwitchTerminalPane,
  target: string | null
): 'shared' | 'unique' | 'rescan' | 'census' {
  const sessionId = pane.session?.id
  if (!sessionId) {
    return 'unique'
  }
  if (!snapshot || snapshot.target !== target) {
    return 'rescan'
  }
  const keys = snapshot.holderPaneKeys.get(sessionId)
  if (keys && keys.size > 1 && terminal.paneForKey) {
    for (const key of keys) {
      if (key === pane.paneKey) {
        continue
      }
      if (terminal.paneForKey(key)?.session?.id === sessionId) {
        return 'shared'
      }
      keys.delete(key)
    }
  }
  if (
    !terminal.ptyIds ||
    !terminal.sessionRowPaneKeys ||
    snapshot.sessionByPty.get(pane.pty.ptyId) !== sessionId ||
    (snapshot.holders.get(sessionId) ?? 0) > 1
  ) {
    return 'rescan'
  }
  for (const key of terminal.sessionRowPaneKeys(sessionId)) {
    if (key !== pane.paneKey) {
      return 'rescan'
    }
  }
  const added = terminal.ptyAddedVersion?.()
  return added === undefined ? 'census' : added === snapshot.ptyAddedVersion ? 'unique' : 'rescan'
}

function hasUnseenPty(
  snapshot: AutomaticPaneHolderSnapshot,
  terminal: AutomaticSwitchTerminalAdapter
): boolean {
  for (const id of terminal.ptyIds?.() ?? []) {
    if (!snapshot.ptyIds.has(id)) {
      return true
    }
  }
  return false
}

export function noteHolderSnapshotRestarted(
  snapshot: AutomaticPaneHolderSnapshot | undefined,
  previousPtyId: string,
  nextPtyId: string,
  paneKey: string,
  sessionId: string | null,
  addedVersion?: number
): void {
  if (!snapshot) {
    return
  }
  const hadPrevious = snapshot.sessionByPty.has(previousPtyId)
  if (snapshot.ptyAddedVersion !== undefined && addedVersion === snapshot.ptyAddedVersion + 1) {
    snapshot.ptyAddedVersion = addedVersion
  }
  snapshot.ptyIds.delete(previousPtyId)
  snapshot.ptyIds.add(nextPtyId)
  snapshot.sessionByPty.delete(previousPtyId)
  snapshot.paneKeyByPty.delete(previousPtyId)
  snapshot.sessionByPty.set(nextPtyId, sessionId)
  snapshot.paneKeyByPty.set(nextPtyId, paneKey)
  if (!hadPrevious && sessionId !== null) {
    addSessionHolder(snapshot, sessionId, paneKey)
  }
}

/** Removes a retired PTY from the snapshot; returns true if the snapshot is now empty. */
export function noteHolderSnapshotPtyExited(
  snapshot: AutomaticPaneHolderSnapshot,
  ptyId: string
): boolean {
  snapshot.ptyIds.delete(ptyId)
  const sessionId = snapshot.sessionByPty.get(ptyId)
  const paneKey = snapshot.paneKeyByPty.get(ptyId)
  snapshot.sessionByPty.delete(ptyId)
  snapshot.paneKeyByPty.delete(ptyId)
  if (sessionId) {
    removeSessionHolder(snapshot, sessionId, paneKey)
  }
  return snapshot.ptyIds.size === 0
}

export class AutomaticPaneHolderStore {
  private readonly byProvider = new Map<AutomaticSwitchProvider, AutomaticPaneHolderSnapshot>()
  private readonly inFlightScanByProvider = new Map<
    AutomaticSwitchProvider,
    { target: string | null; promise: ReturnType<typeof scanAutomaticPaneHolders> }
  >()
  private readonly censuses = new WeakMap<AutomaticPaneHolderSnapshot, Promise<boolean>>()
  private activeScans = 0
  private readonly exitedDuringScan = new Set<string>()

  clear(provider?: AutomaticSwitchProvider): void {
    if (provider !== undefined) {
      this.byProvider.delete(provider)
      this.inFlightScanByProvider.delete(provider)
    } else {
      this.byProvider.clear()
      this.inFlightScanByProvider.clear()
    }
  }

  notePtyExited(ptyId: string): void {
    if (this.activeScans > 0) {
      this.exitedDuringScan.add(ptyId)
    }
    for (const [provider, snapshot] of this.byProvider) {
      if (noteHolderSnapshotPtyExited(snapshot, ptyId)) {
        this.byProvider.delete(provider)
      }
    }
  }

  noteRestarted(
    provider: AutomaticSwitchProvider,
    previousPtyId: string,
    nextPtyId: string,
    paneKey: string,
    sessionId: string | null,
    addedVersion?: number
  ): void {
    noteHolderSnapshotRestarted(
      this.byProvider.get(provider),
      previousPtyId,
      nextPtyId,
      paneKey,
      sessionId,
      addedVersion
    )
  }

  async scan(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    target: string | null
  ) {
    const existing = this.inFlightScanByProvider.get(provider)
    if (existing?.target === target) {
      return existing.promise
    }
    this.activeScans += 1
    const promise = scanAutomaticPaneHolders(terminal, target)
      .then((result) => {
        if (this.inFlightScanByProvider.get(provider)?.promise === promise) {
          for (const ptyId of this.exitedDuringScan) {
            noteHolderSnapshotPtyExited(result.snapshot, ptyId)
          }
          if (result.snapshot.ptyIds.size > 0) {
            this.byProvider.set(provider, result.snapshot)
          } else {
            this.byProvider.delete(provider)
          }
        }
        return result
      })
      .finally(() => {
        if (this.inFlightScanByProvider.get(provider)?.promise === promise) {
          this.inFlightScanByProvider.delete(provider)
        }
        this.activeScans -= 1
        if (this.activeScans === 0) {
          this.exitedDuringScan.clear()
        }
      })
    this.inFlightScanByProvider.set(provider, { target, promise })
    return promise
  }

  async isShared(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    target: string | null
  ): Promise<boolean> {
    const sessionId = pane.session?.id
    if (!sessionId) {
      return false
    }
    const current = this.byProvider.get(provider)
    const verdict = classifySnapshotShared(current, terminal, pane, target)
    if (verdict === 'shared' || verdict === 'unique') {
      return verdict === 'shared'
    }
    if (verdict === 'census' && current) {
      let census = this.censuses.get(current)
      if (!census) {
        census = Promise.resolve().then(() => {
          this.censuses.delete(current)
          return hasUnseenPty(current, terminal)
        })
        this.censuses.set(current, census)
      }
      if (!(await census) && this.byProvider.get(provider) === current) {
        return false
      }
    }
    const { snapshot } = await this.scan(provider, terminal, target)
    return (snapshot.holders.get(sessionId) ?? 0) > 1
  }

  canStop(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    target: string | null
  ): boolean {
    if (!pane.session || !terminal.ptyIds || !terminal.sessionRowPaneKeys) {
      return true
    }
    const snapshot = this.byProvider.get(provider)
    const verdict = classifySnapshotShared(snapshot, terminal, pane, target)
    // The admission census cannot authorize a stop across the restart's asynchronous preparation.
    return (
      verdict === 'unique' ||
      (verdict === 'census' && !!snapshot && !hasUnseenPty(snapshot, terminal))
    )
  }
}
