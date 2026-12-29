import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  AGENT_SESSION_ORCA_STOP_PRESENTATION,
  isAgentSessionOrcaStopCause
} from '#shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import type { AgentSessionResumeTrigger } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  agentSessionFailureWords,
  type AgentSessionFailureWordsContext
} from '#shared/agent-session/failures/agent-session-failure-words'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalStatusItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { orcaShutdownRowClientMessageId } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

type OrcaStopRowJournal = Pick<AgentSessionJournal, 'appendShutdownCut'>

/** Keep legacy stop wording/tone alongside the cause that newer clients render muted. */
export function orcaStopRowBody(
  context: AgentSessionFailureWordsContext | undefined,
  orcaEnd: unknown
): AgentJournalStatusItem {
  return {
    kind: 'status',
    ...agentSessionFailureWords(agentSessionFailureFact('providerExited'), {
      ...context,
      surface: 'row'
    }),
    tone: 'error',
    ...(orcaEnd === 'move' || isAgentSessionOrcaStopCause(orcaEnd)
      ? { presentation: AGENT_SESSION_ORCA_STOP_PRESENTATION, orcaStop: { cause: orcaEnd } }
      : {})
  }
}

/** The exit row could not be saved on the full disk; settling it later still names the disk. */
export function hostDiskFullStopRowBody(
  context: AgentSessionFailureWordsContext | undefined
): AgentJournalStatusItem {
  return {
    kind: 'status',
    ...agentSessionFailureWords(agentSessionFailureFact('hostDiskFull'), {
      ...context,
      surface: 'row'
    }),
    tone: 'error'
  }
}

export async function runningRootTurnItemId(
  journal: Pick<AgentSessionJournal, 'reads'>
): Promise<string | null> {
  return (
    (await journal.reads.generation()).items.findLast(
      (item) => isRootAgentJournalItem(item) && readAgentJournalTurn(item.body)?.state === 'running'
    )?.itemId ?? null
  )
}

/** Explain quit-cut turns after settlement, excluding completed/personal stops; never block quit on failure. */
export async function recordStructuredAgentSessionShutdownCut(input: {
  journal: OrcaStopRowJournal
  sessionId: string
  /** Stopped-child fence keys row identity. */
  fence: number
  /** Current lease fence, advanced beyond the stopped child. */
  rowFence: number
  generation: string
  turnItemId: string | null
  trigger: AgentSessionResumeTrigger | 'move'
  failureTextContext?: AgentSessionFailureWordsContext
  logger: StructuredAgentSessionLogger
}): Promise<void> {
  try {
    const { turnItemId } = input
    if (turnItemId === null) {
      return
    }
    const clientMessageId = orcaShutdownRowClientMessageId(
      input.sessionId,
      input.fence,
      input.generation
    )
    await input.journal.appendShutdownCut({
      identity: { provider: 'orca', clientMessageId },
      body: orcaStopRowBody(input.failureTextContext, input.trigger),
      fence: input.rowFence,
      turnItemId
    })
  } catch (error) {
    if (input.trigger === 'move') {
      throw error
    }
    input.logger.warn('recording why a quit cut a reply failed', {
      scope: 'shutdown-cut-row',
      sessionId: input.sessionId,
      error
    })
  }
}
