import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalSurfaceCloseTarget } from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { namesCliConversation } from '#shared/agent-session/view/structured-agent-cli-conversation-adoption'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { canonicalOrcaSessionId } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import { retireCoordinatorPaneRuns } from '../../orchestration/db/runs/retired-coordinator-runs'
import { handOverCoordinatorRuns } from '../../orchestration/db/runs/run-coordinator-handover'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import type { PtyExitFacts } from './pty-exit-facts'

/** How long an ended pane's Runs wait for the chat that asked to replace it, whose create may fail. */
const REPLACEMENT_CHAT_WAIT_MS = 60_000

/** A pane a chat asked to replace; `deadline` runs from the pane's end. */
type PaneReplacement = {
  paneKey: string
  conversationId: string
  deadline?: ReturnType<typeof setTimeout>
  endedPtyId?: string | null
}

export type CoordinatorPaneRetirementHost = {
  getExistingDb(): OrchestrationDb | null
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null | undefined
  getLeaves(): Iterable<RuntimeLeafRecord>
  getProviderSessionRows(): readonly AgentStatusIpcPayload[]
}

/** Retires the Runs of a coordinator whose pane ended or closed, as nothing reads them any more. */
export class CoordinatorPaneRetirement {
  private readonly replacements = new Set<PaneReplacement>()

  constructor(
    private readonly host: CoordinatorPaneRetirementHost,
    private readonly exitFacts: Pick<PtyExitFacts, 'paneHasSuccessorProcess'>
  ) {}

  /** A client is about to close `closingPaneKeys` to continue this conversation in a chat. */
  expectReplacementChat(
    agent: StructuredAgentId,
    conversationId: string,
    closingPaneKeys: readonly string[]
  ): void {
    for (const row of this.host.getProviderSessionRows()) {
      if (
        !namesCliConversation(row, agent, conversationId) ||
        !closingPaneKeys.some((paneKey) => isEquivalentPaneKey(paneKey, row.paneKey))
      ) {
        continue
      }
      const expected = this.replacementOf(row.paneKey)
      if (expected) {
        expected.conversationId = conversationId
      } else {
        this.replacements.add({ paneKey: row.paneKey, conversationId })
      }
    }
  }

  /** The chat now continuing this conversation takes the Runs of the ended pane it replaced. */
  handOverToChat(conversationId: string, sessionId: string): void {
    if (!isOrcaSessionId(sessionId)) {
      return
    }
    const chat = canonicalOrcaSessionId(sessionId)
    for (const replacement of this.replacements) {
      if (replacement.conversationId === conversationId && replacement.deadline) {
        this.settleReplacement(replacement, (db, paneKey) => {
          handOverCoordinatorRuns(
            db,
            { orcaSessionId: null, paneKey, terminalHandle: null },
            chat,
            {
              departedPtyId: replacement.endedPtyId
            }
          )
        })
      }
    }
  }

  private replacementOf(paneKey: string): PaneReplacement | undefined {
    return [...this.replacements].find((entry) => isEquivalentPaneKey(entry.paneKey, paneKey))
  }

  private settleReplacement(
    replacement: PaneReplacement,
    settle: (db: OrchestrationDb, paneKey: string) => void
  ): void {
    clearTimeout(replacement.deadline)
    this.replacements.delete(replacement)
    try {
      const db = this.host.getExistingDb()
      if (db) {
        settle(db, replacement.paneKey)
      }
    } catch (error) {
      console.warn('[orchestration] could not settle the Runs of a replaced terminal', error)
    }
  }

  /** A coordinator terminal that ended with nothing left in its pane: its Runs have no reader. */
  retireExited(
    paneKeys: Iterable<string | null>,
    ptyId: string | null,
    exitIncarnationId: PtyIncarnationId | undefined
  ): void {
    try {
      // A restored terminal can end before anything opened the database its Runs are in.
      const db = this.host.getExistingDb()
      if (!db) {
        return
      }
      for (const paneKey of paneKeys) {
        if (paneKey && !this.exitFacts.paneHasSuccessorProcess(paneKey, ptyId, exitIncarnationId)) {
          this.retireOrAwaitChat(db, paneKey, ptyId)
        }
      }
    } catch (error) {
      // The exit's cleanup goes on: its Runs stay bound, as before this retirement existed.
      console.warn('[orchestration] could not retire an ended terminal from its Runs', error)
    }
  }

  private retireOrAwaitChat(db: OrchestrationDb, paneKey: string, ptyId: string | null): void {
    const replacement = this.replacementOf(paneKey)
    if (replacement && db.runs.runsBoundToPane(paneKey).length > 0) {
      // Unbinding now would drop its workers' open questions before the chat can take them.
      replacement.endedPtyId ??= ptyId
      replacement.deadline ??= setTimeout(
        () => this.settleReplacement(replacement, retireCoordinatorPaneRuns),
        REPLACEMENT_CHAT_WAIT_MS
      )
      replacement.deadline.unref?.()
      return
    }
    if (replacement) {
      this.replacements.delete(replacement)
    }
    retireCoordinatorPaneRuns(db, paneKey)
  }

  /** The panes a close removes, read before it does: a tab's every leaf, or the one pane. */
  leafIdsClosedBy(worktreeId: string, target: TerminalSurfaceCloseTarget): string[] {
    if (target.kind === 'pane') {
      return [target.leafId]
    }
    const layout = this.host.getWorkspaceSession(worktreeId)?.terminalLayoutsByTabId?.[target.tabId]
    const graphLeafIds = [...this.host.getLeaves()]
      .filter((leaf) => leaf.tabId === target.tabId)
      .map((leaf) => leaf.leafId)
    return [...new Set([...collectLeafIds(layout?.root), ...graphLeafIds])]
  }

  /** A closed pane whose leaf no layout holds any more and no live terminal shows: a slept or
   *  host-lost coordinator closes without an exit, so its close retires its Runs. */
  retireClosedPanes(worktreeId: string, tabId: string, leafIds: readonly string[]): void {
    const layouts = this.host.getWorkspaceSession(worktreeId)?.terminalLayoutsByTabId ?? {}
    const remaining = new Set(
      Object.values(layouts).flatMap((layout) => collectLeafIds(layout?.root))
    )
    const gone = leafIds.filter((leafId) => !remaining.has(leafId))
    // A pane a live terminal still shows retires on that terminal's exit.
    this.retireExited(
      gone.map((leafId) => `${tabId}:${leafId}`),
      null,
      undefined
    )
  }
}
