import { randomUUID } from 'node:crypto'

import { createAgentChildWorkAdmission } from '#shared/agent-status/child-work/agent-status-child-work-admission'
import {
  agentChildWorkFencesEqual,
  type AgentChildWorkRecord
} from '#shared/agent-status/child-work/agent-status-child-work'
import { isLiveChildWork } from '#shared/agent-status/child-work/agent-status-child-work-liveness'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { reconcileAgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-reconciliation'
import type { AgentChildWorkReconcileOutcome } from '#shared/agent-status/child-work/agent-status-child-work-evidence-admission'
import {
  projectAgentChildWorkViews,
  type AgentChildWorkView
} from '#shared/agent-status/child-work/agent-status-child-work-view'
import {
  agentStatusSubjectsEqual,
  parseAgentStatusSubject,
  type AgentStatusStructuredSessionSubject
} from '#shared/agent-status/contracts/agent-status-subject'
import type { AgentStatusStore } from '#shared/agent-status/store/agent-status-store'
import type { AgentStatusSubject } from '#shared/agent-status/contracts/agent-status-subject'
import {
  commandDetailSlotsOf,
  type StructuredChildWorkAuthority,
  type StructuredCommandDetailSlot
} from '../../native-chat/agent-session-wire/command-details/structured-command-detail-slots'

// Superseded evidence is an expected refusal.
const EXPECTED_REFUSALS: ReadonlySet<string> = new Set(['stale-invocation'])

/** The children (subagents, commands) of structured sessions, kept in the canonical status store. */
export class StructuredChildWork {
  constructor(
    /** Read on each use: a status reset replaces the store. */
    private readonly currentStore: () => AgentStatusStore,
    private readonly subjectsByPane: ReadonlyMap<string, ReadonlyMap<string, AgentStatusSubject>>
  ) {}

  /** Child evidence requires an already-published parent and cannot create one. */
  ingest(
    subject: AgentStatusStructuredSessionSubject,
    evidence: AgentChildWorkEvidence[],
    provider: string,
    authority?: StructuredChildWorkAuthority
  ): AgentChildWorkReconcileOutcome | null {
    const parent = parseAgentStatusSubject(subject)
    if (!parent || parent.kind !== 'structured-session') {
      throw new Error('Structured child work requires its exact owner subject')
    }
    const store = this.currentStore()
    if (!store.getParent(parent)) {
      return null
    }
    const outcome = reconcileAgentChildWorkEvidence({
      store,
      admission: createAgentChildWorkAdmission(store, { mintChildWorkId: () => randomUUID() }),
      parent,
      provider,
      evidence,
      liveAdmission: commandDetailSlotsOf(store).observer(
        (childWorkId) => store.getChild(childWorkId),
        authority
      )
    })
    const unexpected = outcome.rejected.filter(({ reason }) => !EXPECTED_REFUSALS.has(reason))
    if (unexpected.length > 0) {
      console.warn(
        '[agent-status-child-work] refused structured child evidence',
        unexpected.map(({ handleId, reason }) => `${handleId}:${reason}`)
      )
    }
    return outcome
  }

  /** One child of this exact parent by its indexed ID, with its private exact command if any. */
  commandDetail(
    subject: AgentStatusStructuredSessionSubject,
    childWorkId: string
  ): { record: AgentChildWorkRecord; slot: StructuredCommandDetailSlot | undefined } | null {
    const parent = parseAgentStatusSubject(subject)
    const record = parent ? this.currentStore().getChild(childWorkId) : null
    if (!parent || !record || !agentStatusSubjectsEqual(record.parent, parent)) {
      return null
    }
    return { record, slot: commandDetailSlotsOf(this.currentStore()).read(record) }
  }

  records(subject: AgentStatusStructuredSessionSubject): AgentChildWorkRecord[] {
    const parent = parseAgentStatusSubject(subject)
    return parent ? this.currentStore().getChildren(parent) : []
  }

  recordsForPane(paneKey: string): AgentChildWorkRecord[] {
    const subjects = this.subjectsByPane.get(paneKey)
    return subjects
      ? [...subjects.values()].flatMap((s) =>
          s.kind === 'structured-session' ? this.records(s) : []
        )
      : []
  }

  /** Only running work retains its handles. */
  handles(subject: AgentStatusStructuredSessionSubject): Set<string> {
    return new Set(
      this.records(subject).flatMap((child) =>
        child.membership === 'live' && isLiveChildWork(child)
          ? this.currentStore()
              .getAliasesForChild(child.childWorkId)
              .filter(({ fence }) => agentChildWorkFencesEqual(fence, child.invocation))
              .map(({ alias }) => alias)
          : []
      )
    )
  }

  views(subject: AgentStatusStructuredSessionSubject): AgentChildWorkView[] {
    const children = this.records(subject)
    return projectAgentChildWorkViews(
      children,
      children.flatMap((child) => this.currentStore().getAliasesForChild(child.childWorkId))
    )
  }
}
