import type { JournalReopenFloor } from './queued-messages/queued-message-pause-marks'
import type { PromptStandingRead } from '../agent-session-wire/observations/structured-agent-session-prompt-standing'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../shared/agent-session/agent-session-wire'
import type { HostUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionWorkEvidence } from '../agent-session-wire/observations/structured-agent-session-work-evidence'
import type { JournalLatestStop } from './context-epochs/journal-stop-turn-end'
import type { JournalStatusState } from './journal-status-state'
import type { JournalStatusIndicators } from './journal-status-indicators'

/** Only live owners and sets cross the read boundary; no callback or history mirror does. */
export type JournalWorkAuthority = {
  handle: string
  record: StructuredAgentSessionWorkEvidence['record']
  ended?: StructuredAgentSessionWorkEvidence['ended']
  replaced?: StructuredAgentSessionWorkEvidence['replaced']
  child?: { fence: number; heldSends?: string[] } | null
  handingOver: string[]
  continuingUnadmitted: string[]
  finalizing: string[]
  openedThrough: AgentJournalCursor
  reopenFloor: JournalReopenFloor | null
  operationalRevision: number
  stopRevision: number
  stop: JournalLatestStop | null
}

export type JournalCurrentWorkAuthority = Omit<
  JournalWorkAuthority,
  'stop' | 'stopRevision' | 'reopenFloor'
>

export type JournalObserverRead = {
  authority: JournalWorkAuthority
  start: number
  floor?: number
  firstInputSubmissionKey: string | null
  /** A bot's session, whose quiet-marker answers the preview skips. */
  botSession?: true
}

export type JournalObserverResult = {
  cursor: AgentJournalCursor
  physicalCursor: AgentJournalCursor
  lastActivityAt: number
  authority: JournalWorkAuthority
  /** goalContinues: the live provider starts the next turn itself, so a settled success is not the end. */
  state: JournalStatusState & { goalContinues?: true }
  indicators: JournalStatusIndicators
  usageLimitCut: HostUsageLimitCut | null
  signedOutContinue?: HostUsageLimitCut | null
  work: {
    promptStandings?: PromptStandingRead
    liveFence: number | null
    /** The live provider starts the next turn itself, so a settled success is not the end. */
    goalContinues?: true
    allowsObservation: boolean
    working: boolean
    commandAdmission: { promptPending: boolean; owesSend: boolean; handoverOwesSend: boolean }
    owesAnySend: boolean
    owedEnteredSubmissions: AgentJournalSubmission[]
    owedSendingSubmissions: AgentJournalSubmission[]
    activeTurn: { item: AgentJournalRenderItem; turnId: string } | null
    /** The message that opened the running turn (one sent into it joined it); null when none runs. */
    activeTurnOpener?: AgentJournalRenderItem | null
    latestTurn: AgentSessionLatestTurn | null
    actionablePrompts: AgentJournalRenderItem[]
    restatedSubmissions: AgentJournalSubmission[]
    viewKey: string
    workViewKey: string
  }
}

/** Copy the finite authority contract; compare live sets independently of insertion order. */
export function copyJournalWorkAuthority(authority: JournalWorkAuthority): JournalWorkAuthority {
  return {
    ...copyJournalCurrentWorkAuthority(authority),
    reopenFloor: authority.reopenFloor && {
      epoch: authority.reopenFloor.epoch,
      sequence: authority.reopenFloor.sequence,
      ...(authority.reopenFloor.held === undefined ? {} : { held: authority.reopenFloor.held })
    },
    stopRevision: authority.stopRevision,
    stop: structuredClone(authority.stop)
  }
}

export function copyJournalCurrentWorkAuthority(
  authority: JournalCurrentWorkAuthority
): JournalCurrentWorkAuthority {
  const { record, ended, replaced, child, openedThrough } = authority
  return {
    handle: authority.handle,
    record:
      record === null
        ? null
        : {
            currentFence: record.currentFence,
            ownerObservation: {
              claimStatus: record.ownerObservation.claimStatus,
              unreconciled: record.ownerObservation.unreconciled,
              handoffStage: record.ownerObservation.handoffStage
            },
            ...(record.providerContextBoundary
              ? {
                  providerContextBoundary: {
                    operationId: record.providerContextBoundary.operationId,
                    afterFence: record.providerContextBoundary.afterFence
                  }
                }
              : {}),
            ...(record.providerSwitchedAtFence !== undefined
              ? { providerSwitchedAtFence: record.providerSwitchedAtFence }
              : {})
          },
    ended: ended && { fence: ended.fence, rootGone: ended.rootGone, cause: ended.cause },
    replaced: replaced && { fence: replaced.fence, ...(replaced.kept ? { kept: true } : {}) },
    child:
      child === null || child === undefined
        ? child
        : {
            fence: child.fence,
            heldSends: child.heldSends === undefined ? undefined : [...child.heldSends].sort()
          },
    handingOver: [...authority.handingOver].sort(),
    continuingUnadmitted: [...authority.continuingUnadmitted].sort(),
    finalizing: [...authority.finalizing].sort(),
    openedThrough: { epoch: openedThrough.epoch, sequence: openedThrough.sequence },
    operationalRevision: authority.operationalRevision
  }
}

function sameStringMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      const left = [...a].sort()
      const right = [...b].sort()
      return left.every((value, index) => value === right[index])
    }
  }
  return true
}

/** Compare the same live fields as the snapshot, ignoring insertion order of send IDs. */
export function sameJournalCurrentWorkAuthority(
  a: JournalCurrentWorkAuthority,
  b: JournalCurrentWorkAuthority
): boolean {
  if (a === b) {
    return true
  }
  if (
    a.handle !== b.handle ||
    a.operationalRevision !== b.operationalRevision ||
    a.openedThrough.epoch !== b.openedThrough.epoch ||
    a.openedThrough.sequence !== b.openedThrough.sequence
  ) {
    return false
  }
  if (a.record !== b.record) {
    if (
      a.record === null ||
      b.record === null ||
      a.record.currentFence !== b.record.currentFence ||
      a.record.ownerObservation.claimStatus !== b.record.ownerObservation.claimStatus ||
      a.record.ownerObservation.unreconciled !== b.record.ownerObservation.unreconciled ||
      a.record.ownerObservation.handoffStage !== b.record.ownerObservation.handoffStage ||
      a.record.providerContextBoundary?.operationId !==
        b.record.providerContextBoundary?.operationId ||
      a.record.providerContextBoundary?.afterFence !==
        b.record.providerContextBoundary?.afterFence ||
      a.record.providerSwitchedAtFence !== b.record.providerSwitchedAtFence
    ) {
      return false
    }
  }
  if (a.ended !== b.ended) {
    if (
      !a.ended ||
      !b.ended ||
      a.ended.fence !== b.ended.fence ||
      a.ended.rootGone !== b.ended.rootGone ||
      a.ended.cause !== b.ended.cause
    ) {
      return false
    }
  }
  if (a.replaced !== b.replaced) {
    if (
      !a.replaced ||
      !b.replaced ||
      a.replaced.fence !== b.replaced.fence ||
      Boolean(a.replaced.kept) !== Boolean(b.replaced.kept)
    ) {
      return false
    }
  }
  if (a.child !== b.child) {
    if (
      a.child === null ||
      a.child === undefined ||
      b.child === null ||
      b.child === undefined ||
      a.child.fence !== b.child.fence
    ) {
      return false
    }
    if (a.child.heldSends !== b.child.heldSends) {
      if (
        a.child.heldSends === undefined ||
        b.child.heldSends === undefined ||
        !sameStringMultiset(a.child.heldSends, b.child.heldSends)
      ) {
        return false
      }
    }
  }
  return (
    sameStringMultiset(a.handingOver, b.handingOver) &&
    sameStringMultiset(a.continuingUnadmitted, b.continuingUnadmitted) &&
    sameStringMultiset(a.finalizing, b.finalizing)
  )
}

export function sameJournalWorkAuthority(
  a: JournalWorkAuthority,
  b: JournalWorkAuthority
): boolean {
  if (a === b) {
    return true
  }
  if (a.stopRevision !== b.stopRevision || !sameJournalCurrentWorkAuthority(a, b)) {
    return false
  }
  if (a.reopenFloor !== b.reopenFloor) {
    if (
      a.reopenFloor === null ||
      b.reopenFloor === null ||
      a.reopenFloor.epoch !== b.reopenFloor.epoch ||
      a.reopenFloor.sequence !== b.reopenFloor.sequence ||
      a.reopenFloor.held !== b.reopenFloor.held
    ) {
      return false
    }
  }
  return a.stop === b.stop || JSON.stringify(a.stop) === JSON.stringify(b.stop)
}
