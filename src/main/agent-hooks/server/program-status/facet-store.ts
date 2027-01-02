import type { ParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import { type ProgramStatusFacet, programStatusFacetsEqual } from '#shared/program-status/facet'
import { isTurnScopedProgramStatusKind } from '#shared/program-status/protocol'
import { pickPaneRowFacets, type UserAttention } from '#shared/program-status/user-attention'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import { movePaneEntry } from '../persistence/revisioned-map'
import { isClaudeApprovalHookRetired } from './claude-approval-hook-state'
import { isOpenCodeHookRow } from './hook-precedence'

// Bound retained facets across long sessions; evict the least recently changed first.
const MAX_PROGRAM_STATUS_FACETS = 1024

/** One question or approval a program reports open; a later one, even with the same text, is another object. */
export type ProgramDialog = {
  readonly report: ProgramStatusFacet
  /** A hook showed it is over before the program did. */
  ended?: true
}

type StoredProgramStatus = {
  facet: ProgramStatusFacet
  /** Ordered lifecycle state; chunk facets retain only their last report. */
  working?: boolean
  /** New working evidence can supersede a hook-settled turn. */
  workingSince?: number
  /** A prompt hook claimed the latest working run. */
  promptClaimed?: boolean
  /** The user typed since the run began: an interrupt, or the next prompt, which the rest cannot be. */
  inputSinceWorking?: boolean
  /** The agent the latest ordered state came from. */
  agentType?: string
  /** Set while the facet reports a dialog open. */
  dialog?: ProgramDialog
}

/** Two reports in a row that differ only in progress are about one dialog. */
function sameDialog(a: ProgramStatusFacet, b: ProgramStatusFacet): boolean {
  return a.state === b.state && a.kind === b.kind && a.message === b.message
}

function dialogOf(facet: ProgramStatusFacet): ProgramDialog | undefined {
  return facet.state === 'blocked' && isTurnScopedProgramStatusKind(facet.kind)
    ? { report: facet }
    : undefined
}

/** Runtime-only facets are stitched at publication; noteState requires the chunk's facet first. */
export class ProgramStatusFacetStore {
  private readonly byPaneKey = new Map<string, StoredProgramStatus>()
  /** What hooks and scripts asked the person for; it outlives the program's own report and its sleep. */
  private readonly userAttentionByPaneKey = new Map<string, UserAttention>()

  set(paneKey: string, facet: ProgramStatusFacet | null): boolean {
    const previous = this.byPaneKey.get(paneKey)
    if (facet === null) {
      return this.byPaneKey.delete(paneKey)
    }
    if (programStatusFacetsEqual(previous?.facet, facet)) {
      return false
    }
    this.byPaneKey.delete(paneKey)
    this.byPaneKey.set(paneKey, {
      ...previous,
      facet,
      dialog: previous && sameDialog(previous.facet, facet) ? previous.dialog : dialogOf(facet)
    })
    if (this.byPaneKey.size > MAX_PROGRAM_STATUS_FACETS) {
      const oldest = this.byPaneKey.keys().next().value
      if (oldest !== undefined) {
        this.byPaneKey.delete(oldest)
      }
    }
    return true
  }

  get(paneKey: string): ProgramStatusFacet | undefined {
    return this.byPaneKey.get(paneKey)?.facet
  }

  /** The dialog Claude reports open while no hook of Orca's does, until a hook ends it: only another report opens one again. */
  openDialog(paneKey: string): ProgramDialog | undefined {
    const dialog = this.byPaneKey.get(paneKey)?.dialog
    return dialog?.ended || !isClaudeApprovalHookRetired() ? undefined : dialog
  }

  reportsWorking(paneKey: string, agentType: string): boolean {
    const stored = this.byPaneKey.get(paneKey)
    return stored?.facet.state === 'working' && stored.agentType === agentType
  }

  /** Return the latest working transition time while consuming states in report order. */
  noteState(
    paneKey: string,
    { state, agentType }: Pick<ParsedAgentStatusPayload, 'state' | 'agentType'>,
    at: number
  ): number | undefined {
    const stored = this.byPaneKey.get(paneKey)
    if (stored === undefined) {
      return undefined
    }
    stored.agentType = agentType
    if (state === 'working' && stored.working !== true) {
      stored.workingSince = at
      stored.promptClaimed = false
      stored.inputSinceWorking = false
    }
    stored.working = state === 'working'
    if (state !== 'waiting') {
      // A chunk that also reopens the same dialog left the facet as it was.
      stored.dialog = dialogOf(stored.facet)
    }
    return stored.workingSince
  }

  /** A submitted prompt claims the latest working run unless one already did, in which case the
   *  prompt belongs to a run not yet reported. The run may already have rested. */
  claimPrompt(paneKey: string): boolean {
    const stored = this.byPaneKey.get(paneKey)
    if (stored?.workingSince === undefined || stored.promptClaimed) {
      return false
    }
    stored.promptClaimed = true
    return true
  }

  noteInput(paneKey: string): void {
    const stored = this.byPaneKey.get(paneKey)
    if (stored?.workingSince !== undefined) {
      stored.inputSinceWorking = true
    }
  }

  /** The agent's claimed run went idle with no result and no input: a prompt hook blocked the prompt. */
  claimedRunRestedWithoutResult(paneKey: string, agentType: string): boolean {
    const stored = this.byPaneKey.get(paneKey)
    return (
      stored?.promptClaimed === true &&
      stored.inputSinceWorking !== true &&
      stored.agentType === agentType &&
      stored.working === false &&
      stored.facet.state === 'idle'
    )
  }

  userAttentionAt(paneKey: string): number | undefined {
    return this.userAttentionByPaneKey.get(paneKey)?.at
  }

  /** Null takes the mark back; false when there was none. */
  setUserAttention(paneKey: string, attention: UserAttention | null): boolean {
    if (attention === null) {
      return this.userAttentionByPaneKey.delete(paneKey)
    }
    this.userAttentionByPaneKey.set(paneKey, attention)
    return true
  }

  delete(paneKey: string): void {
    this.byPaneKey.delete(paneKey)
  }

  move(fromPaneKey: string, toPaneKey: string): void {
    movePaneEntry(this.userAttentionByPaneKey, fromPaneKey, toPaneKey)
    const stored = this.byPaneKey.get(fromPaneKey)
    if (stored === undefined) {
      return
    }
    this.byPaneKey.delete(fromPaneKey)
    this.byPaneKey.set(toPaneKey, stored)
  }

  clear(): void {
    this.byPaneKey.clear()
    this.userAttentionByPaneKey.clear()
  }

  /** Stitch without mutating the stored row. */
  stitch<
    T extends Pick<
      EnrichedAgentHookEventPayload,
      'paneKey' | 'programStatus' | 'userAttention' | 'observation' | 'payload'
    >
  >(row: T): T {
    // Another session's block or title must not decorate this pane.
    const facet = isOpenCodeHookRow(row) ? undefined : this.byPaneKey.get(row.paneKey)?.facet
    const userAttention = this.userAttentionByPaneKey.get(row.paneKey)
    if (facet === row.programStatus && userAttention === row.userAttention) {
      return row
    }
    const { programStatus: _staleFacet, userAttention: _staleAttention, ...rest } = row
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replacing optional keys keeps T's shape.
    return { ...rest, ...pickPaneRowFacets({ programStatus: facet, userAttention }) } as T
  }
}
