import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import * as recOpts from '../../../runtime/agent-session/records/agent-session-record-options'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type * as hostTypes from '../host/structured-agent-session-host-types'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { hasConversationHistorySinceClear } from './structured-agent-session-provider-handoff'

type FlushHost = Pick<StructuredAgentSessionMutationContext, 'sessions'> & {
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'store' | 'now'>
  clientDelivery: { subscribers: { publish: (id: string, j: AgentSessionJournal) => void } }
}

export async function flushPendingModelChange(
  host: FlushHost,
  sessionId: string,
  session: hostTypes.StructuredAgentSessionHostSession,
  initial: AgentSessionRecord
): Promise<void> {
  const work = { store: host.deps.store, sessions: host.sessions }
  let cur: AgentSessionRecord | null | undefined = initial
  let published = false
  try {
    for (let i = 0; i < 3 && cur; i += 1) {
      const p = cur.pendingModelChange
      const { claimStatus, ownerProcess, runtimeFence: fence } = cur.lease
      const okL = claimStatus === 'live' || (claimStatus === 'released' && ownerProcess === null)
      const st =
        p && okL
          ? (await readHostStructuredAgentSessionWork(work, sessionId, { kind: 'state' })).state
          : null
      if (!p || !st || st.activeTurn !== null) {
        return
      }
      const curOpts = cur.options ?? {}
      const has = await hasConversationHistorySinceClear(session.journal, fence)
      const now = Math.max(host.deps.now?.() ?? Date.now(), cur.updatedAt + 1)
      const guard = { expectedUpdatedAt: cur.updatedAt, expectedOptions: curOpts }
      const opts = { sessionId, fence, options: curOpts, pendingModelChange: null, now, ...guard }
      const saved = await host.deps.store.replaceSessionOptions(opts)
      const cleared =
        saved?.updatedAt === now &&
        !saved.pendingModelChange &&
        recOpts.shallowOptionsEqual(saved.options ?? {}, curOpts)
      if (!cleared) {
        cur = saved?.pendingModelChange ? (host.deps.store.getRecord(sessionId) ?? saved) : null
        continue
      }
      const clientMessageId = ps.modelSwitchDividerItemId(fence, p)
      const id = { provider: 'orca' as const, clientMessageId }
      if (has && !(await session.journal.reads.itemBody(agentJournalItemKey(id)))) {
        const body = recOpts.modelSwitchStatusBody(cur.provider, p)
        await session.journal.appendItem(id, body, { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
        published = true
      }
      return
    }
  } finally {
    if (published) {
      host.clientDelivery.subscribers.publish(sessionId, session.journal)
    }
  }
}
