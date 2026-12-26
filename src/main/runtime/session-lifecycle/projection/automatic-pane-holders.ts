import { isEquivalentPaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'

export type AutomaticPaneHolderSnapshot = {
  target: string | null
  changedPtys?: Set<string | null>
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
  const ptyIds = new Set(terminal.ptyIds?.())
  const panes = await terminal.panes()
  const snapshot: AutomaticPaneHolderSnapshot = {
    target,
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
): 'shared' | 'unique' | 'rescan' {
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
      if (isEquivalentPaneKey(key, pane.paneKey)) {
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
  for (const id of snapshot.changedPtys ?? terminal.ptyIds()) {
    if (id === null || !snapshot.ptyIds.has(id)) {
      return 'rescan'
    }
  }
  snapshot.changedPtys?.clear()
  for (const key of terminal.sessionRowPaneKeys(sessionId)) {
    if (!isEquivalentPaneKey(key, pane.paneKey)) {
      return 'rescan'
    }
  }
  return 'unique'
}

export function noteHolderSnapshotRestarted(
  snapshot: AutomaticPaneHolderSnapshot | undefined,
  previousPtyId: string,
  nextPtyId: string,
  paneKey: string,
  sessionId: string | null
): void {
  if (!snapshot) {
    return
  }
  const hadPrevious = snapshot.sessionByPty.has(previousPtyId)
  const previousPaneKey = snapshot.paneKeyByPty.get(previousPtyId)
  snapshot.ptyIds.delete(previousPtyId)
  snapshot.changedPtys?.delete(previousPtyId)
  snapshot.ptyIds.add(nextPtyId)
  snapshot.sessionByPty.delete(previousPtyId)
  snapshot.paneKeyByPty.delete(previousPtyId)
  snapshot.sessionByPty.set(nextPtyId, sessionId)
  snapshot.paneKeyByPty.set(nextPtyId, paneKey)
  if (sessionId !== null) {
    if (!hadPrevious) {
      addSessionHolder(snapshot, sessionId, paneKey)
    } else if (previousPaneKey && previousPaneKey !== paneKey) {
      const keys = snapshot.holderPaneKeys.get(sessionId)
      keys?.delete(previousPaneKey)
      keys?.add(paneKey)
    }
  }
}

/** Removes a retired PTY from the snapshot; returns true if the snapshot is now empty. */
export function noteHolderSnapshotPtyExited(
  snapshot: AutomaticPaneHolderSnapshot,
  ptyId: string
): boolean {
  snapshot.changedPtys?.delete(ptyId)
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
    sessionId: string | null
  ): void {
    noteHolderSnapshotRestarted(
      this.byProvider.get(provider),
      previousPtyId,
      nextPtyId,
      paneKey,
      sessionId
    )
  }

  async scan(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    target: string | null,
    changed?: Set<string | null>
  ) {
    const existing = this.inFlightScanByProvider.get(provider)
    if (!changed && existing?.target === target) {
      return existing.promise
    }
    if (changed) {
      this.byProvider.delete(provider)
    }
    this.activeScans += 1
    const promise = scanAutomaticPaneHolders(terminal, target)
      .then((result) => {
        if (this.inFlightScanByProvider.get(provider)?.promise === promise) {
          for (const ptyId of this.exitedDuringScan) {
            noteHolderSnapshotPtyExited(result.snapshot, ptyId)
          }
          if (result.snapshot.ptyIds.size > 0) {
            result.snapshot.changedPtys = changed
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
    const verdict = classifySnapshotShared(this.byProvider.get(provider), terminal, pane, target)
    if (verdict !== 'rescan') {
      return verdict === 'shared'
    }
    const tracked = this.byProvider.get(provider)?.changedPtys
    const changed = tracked?.has(null) ? undefined : tracked
    changed?.clear()
    const { snapshot } = await this.scan(provider, terminal, target, changed)
    return (snapshot.holders.get(sessionId) ?? 0) > 1
  }
}
