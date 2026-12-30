import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { SleptLeafHandles } from '../../session-graph/slept-leaf-handles'
import { resolveTerminalManualTitle } from './terminal-manual-title'
import { followExportedPaneKeys } from '../identity/exported-pane-key-follow'
import type { TerminalHandles } from '../identity/terminal-handles'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import { ptyRecordForPaneKey } from '../query/pty-pane-record'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import {
  paneOfPty,
  type PtyPane,
  type PtyPaneOf,
  type PtyPaneSource
} from '../surface/pty-pane-query'
import { resolveRemotePaneTerminalHandle } from '../surface/remote-layout-subscription-pool'
import { runtimeLeafKey } from './runtime-leaf-record-projection'
import type { RuntimeLeafRecord, RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'
import type { TerminalRecordsDeps } from './terminal-records-contract'

/** Which pane holds each terminal, and which terminal a pane key stands for. */
export class PaneTerminals {
  constructor(
    private readonly deps: Pick<
      TerminalRecordsDeps,
      'mainSurfaces' | 'host' | 'ptyHost' | 'sessions'
    >,
    private readonly identity: TerminalIdentitySource,
    private readonly terminalHandles: TerminalHandles,
    private readonly sleptLeafHandles: SleptLeafHandles
  ) {}

  // Main's index answers with or without a window's graph: each layout write is a new partition.
  of(pty: PtyPaneSource | null | undefined): PtyPane {
    return paneOfPty(pty, (ptyId) => this.deps.mainSurfaces.publisher().findPaneForPty(ptyId))
  }

  /** One lookup over today's layout, for a pass that asks about many terminals. */
  captureReader(): PtyPaneOf {
    const mainPane = this.deps.mainSurfaces.publisher().capturePaneLookup()
    return (pty) => paneOfPty(pty, mainPane)
  }

  keyOf(
    pty: RuntimePtyWorktreeRecord | null | undefined,
    context?: TerminalIdentityReadContext
  ): string | null {
    return (context && pty ? context.paneOf(pty) : this.of(pty)).paneKey
  }

  ptyIn(paneKey: string, context?: TerminalIdentityReadContext): RuntimePtyWorktreeRecord | null {
    return ptyRecordForPaneKey(
      paneKey,
      {
        leaves: this.identity.leaves,
        ptys: this.identity.ptys,
        leafKey: runtimeLeafKey,
        capturePaneOf: () => this.captureReader(),
        leavesForId: (id) => this.identity.paneCandidates.leavesForId(id),
        ptysForPane: (pane) => this.deps.mainSurfaces.ptysForPane(pane)
      },
      context
    )
  }

  /** The terminal a pane's status is about, live or kept after it ended, for where it goes. */
  ptyOfStatus(paneKey: string): Pick<RuntimePtyWorktreeRecord, 'ptyId' | 'worktreeId'> | null {
    const bound = this.ptyIn(paneKey)
    if (bound) {
      return bound
    }
    // Retired/re-filed PTYs leave live layout bindings while their records remain.
    const leafId = parsePaneKey(paneKey)?.leafId
    let ended: RuntimePtyWorktreeRecord | null = null
    for (const pty of this.identity.ptys.values()) {
      const recordedHere =
        pty.paneKey === paneKey || (leafId && parsePaneKey(pty.paneKey ?? '')?.leafId === leafId)
      if (recordedHere && pty.connected) {
        return pty
      }
      if (recordedHere) {
        ended = pty
      }
    }
    return ended
  }

  livePtyIdIn(paneKey: string, context?: TerminalIdentityReadContext): string | null {
    const pty = this.ptyIn(paneKey, context)
    if (!pty) {
      return null
    }
    // Main's bound terminal may survive listing gaps; only certified exit frees its pane.
    const live = this.deps.ptyHost().getPtyLivenessVerdict(pty.ptyId)?.status !== 'exited'
    return live ? pty.ptyId : null
  }

  worktreeIdOf(paneKey: string): string | null {
    return this.leafAt(paneKey)?.worktreeId ?? this.ptyIn(paneKey)?.worktreeId ?? null
  }

  /** Moves agent status keyed by a re-homed terminal's exported pane key to the pane it is in. */
  followExportedKeys(): void {
    // Captured on the first terminal asked about: most passes ask about none.
    let paneOf: PtyPaneOf | undefined
    followExportedPaneKeys(this.identity.ptys.values(), (pty) => {
      paneOf ??= this.captureReader()
      return paneOf(pty).paneKey
    })
  }

  /** The terminal's manual name: its saved tab's, or the rename's while no saved tab holds it. */
  manualTitleOf(pty: RuntimePtyWorktreeRecord): string | null {
    const session = this.deps.sessions().getWorkspaceSessionForWorktree(pty.worktreeId)
    const tab = session?.tabsByWorktree[pty.worktreeId]?.find(
      (candidate) => candidate.id === this.of(pty).tabId
    )
    return resolveTerminalManualTitle(tab?.customTitle, pty.manualTitle)
  }

  /** The handle a paired desktop drives one of its panes by. */
  remoteHandleOf(ptyId: string, liveLeafPtyIdOf: (handle: string) => string | null | undefined) {
    return resolveRemotePaneTerminalHandle(
      {
        pty: this.identity.ptys.get(ptyId),
        verdictStatus: this.deps.ptyHost().getPtyLivenessVerdict(ptyId)?.status,
        issueHandle: (pty) => this.terminalHandles.issuePty(pty),
        resolveLiveLeafPtyId: liveLeafPtyIdOf
      },
      ptyId
    )
  }

  handleIn(paneKey: string, context?: TerminalIdentityReadContext): string | null {
    const leaf = this.leafAt(paneKey)
    if (leaf?.ptyId && leaf.connected) {
      return this.terminalHandles.issueLeaf(leaf, context)
    }
    const pty = this.ptyIn(paneKey, context)
    if (pty?.connected) {
      return this.terminalHandles.issuePty(pty, context)
    }
    // A slept pane keeps its own name: the stopped process's synthetic handle cannot wake it.
    const slept = leaf && !leaf.ptyId ? this.sleptLeafHandles.handleOf(leaf) : null
    if (slept) {
      return slept
    }
    if (leaf?.ptyId) {
      return this.terminalHandles.issueLeaf(leaf, context)
    }
    return pty ? this.terminalHandles.issuePty(pty, context) : null
  }

  private leafAt(paneKey: string): RuntimeLeafRecord | undefined {
    const parsed = parsePaneKey(paneKey)
    return parsed
      ? this.identity.leaves.get(runtimeLeafKey(parsed.tabId, parsed.leafId))
      : undefined
  }
}
