import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type {
  RuntimeMobileSessionTabCloseResult,
  RuntimeSessionTabCloseReason
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimePtyTabCloseAuthority } from '../../terminal/records/runtime-terminal-state-records'
import type { ClientSessionTabSelectionStore } from '../../client/navigation/client-session-tab-selection'

export type MobileSessionTabCloseOptions = {
  /** Whom the close is for (rule 4, teammate-rules.ts): the caller's at an RPC handler, the host's
   *  for its own terminals. A teammate's in their own Home closes in their own list. */
  person: TabPerson
  reason?: RuntimeSessionTabCloseReason
  // COMPAT(session-tabs-clients): session.tabs clients' publication fence on closes; remove once no supported client (phone or older desktop) speaks session.tabs.
  expectedPublicationEpoch?: string
  expectedTerminalHandle?: string
  clientNavigationId?: string
  localPtyTeardownOwnedExternally?: boolean
  expectedPtyCloseAuthority?: RuntimePtyTabCloseAuthority
  force?: boolean
  /** A finished Setup tab: refuse (`setup_tab_kept`) at the close decision unless it is still alone-in-tab, unpinned, untouched by driving input, and not the last tab. */
  autoCloseSetup?: {
    isPinned: (parentTabId: string) => boolean
    hasUserDrivenInput?: () => boolean
    /** The pane and process whose Setup finished; the tab must still hold only it. */
    leafId: string
    ptyId: string
  }
}

// Tombstones hide tabs until activation; only proven host retirement may hide a still-published tab.

// Type-only brand adds no field to mixed-version RPC replies.
declare const mobileSessionTabCloseOutcomeBrand: unique symbol

// Require each close return site to choose an outcome constructor.
export type MobileSessionTabCloseOutcome = RuntimeMobileSessionTabCloseResult & {
  readonly [mobileSessionTabCloseOutcomeBrand]: never
}

type MobileSessionTabCloseRefusalReason = NonNullable<
  RuntimeMobileSessionTabCloseResult['refusalReason']
>

// Couple verified host retirement with its selection tombstone here to prevent drift.
export function committedMobileSessionTabClose(
  selections: Pick<ClientSessionTabSelectionStore, 'forgetTabs'>,
  worktreeId: string,
  closedTabIds: readonly string[]
): MobileSessionTabCloseOutcome {
  selections.forgetTabs(worktreeId, closedTabIds)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this constructor brands the outcome after committed retirement.
  return { closed: true, retirementConfirmed: true } as MobileSessionTabCloseOutcome
}

// Renderer notifications are unacknowledged and may be declined; delegated close must never tombstone.
export function delegatedMobileSessionTabClose(): MobileSessionTabCloseOutcome {
  return { closed: true } as MobileSessionTabCloseOutcome
}

// Refusal sites choose whether to restore a client's pruned mirror via snapshotRepublished.
export function refusedMobileSessionTabClose(
  refusalReason: MobileSessionTabCloseRefusalReason,
  options: { snapshotRepublished?: boolean } = {}
): MobileSessionTabCloseOutcome {
  return {
    closed: true,
    refused: true,
    refusalReason,
    ...(options.snapshotRepublished ? { snapshotRepublished: true as const } : {})
  } as MobileSessionTabCloseOutcome
}
