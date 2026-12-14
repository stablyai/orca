import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import { botHomes } from '../../../../shared/bots/bot-home-of'
import {
  isBotBackgroundRun,
  type BotBackgroundRuns
} from '../../../bots/bot-background-run-records'
import type { CodexSession } from './codex-structured-session-state'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

export type CodexBackgroundRunSources = {
  lookAround?: BotBackgroundRuns
  bots?: () => readonly Parameters<typeof botHomes>[0][]
  automations?: () => readonly Automation[]
  automationRuns?: () => readonly AutomationRun[]
  isThreadLinked?: (sessionId: string) => boolean
  isWorker?: (record: AgentSessionRecord) => boolean
}

/** Single decision point for which Codex sessions are background runs that archive on settle. */
export function isCodexBackgroundRun(
  record: AgentSessionRecord,
  sources: CodexBackgroundRunSources
): boolean {
  if (record.provider !== 'codex' || sources.isWorker?.(record)) {
    return false
  }
  const { sessionId } = record
  if (sources.bots?.().some((b) => botHomes(b).some((h) => h.sessionId === sessionId))) {
    return false
  }
  if (sources.lookAround && isBotBackgroundRun(sources.lookAround, record)) {
    return true
  }
  const matches = (sources.automationRuns?.() ?? []).filter(
    (run) => run.sessionKind === 'chat' && run.chatSessionId === sessionId
  )
  if (matches.length !== 1 || matches[0].handledInTurn === true) {
    return false
  }
  const automation = sources.automations?.().find((entry) => entry.id === matches[0].automationId)
  if (!automation) {
    return false
  }
  return automation.bot
    ? automation.bot.runsIn === 'new' &&
        automation.bot.chat?.sessionId !== sessionId &&
        !sources.isThreadLinked?.(sessionId)
    : !automation.reuseSession
}

export function attachCodexBackgroundRunArchive(
  host: Pick<
    StructuredAgentSessionHost,
    'deps' | 'subscribeTurnCompletions' | 'archiveIdleSession'
  >,
  isBackgroundRun: (record: AgentSessionRecord) => boolean
): () => void {
  const archivedThreads = new Set<string>()
  const inFlight = new Set<string>()
  return host.subscribeTurnCompletions({
    id: 'codex-background-run-archive',
    emit: (event) => {
      if (event.type !== 'completion') {
        return
      }
      const { sessionId } = event.completion
      const initial = host.deps.store.getRecord(sessionId)
      if (
        !initial ||
        initial.provider !== 'codex' ||
        inFlight.has(sessionId) ||
        !isBackgroundRun(initial)
      ) {
        return
      }
      inFlight.add(sessionId)
      void host
        .archiveIdleSession(sessionId, async (record) => {
          const threadId = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
            .nativeId
          if (!threadId || archivedThreads.has(threadId) || !isBackgroundRun(record)) {
            return false
          }
          const outcome = await host.deps.adapter.archiveProviderSession?.({
            record,
            providerSessionId: threadId
          })
          if (outcome === 'archived' || outcome === 'skipped') {
            archivedThreads.add(threadId)
          }
          return outcome === 'archived'
        })
        .catch((error: unknown) =>
          host.deps.logger.warn('archiving a settled Codex background run failed', {
            scope: 'codex-background-archive',
            sessionId,
            error
          })
        )
        .finally(() => inFlight.delete(sessionId))
    }
  })
}

export function createCodexSessionArchiver(
  sessions: ReadonlyMap<string, CodexSession>,
  deps: () => { requestTimeoutMs?: number; logger?: StructuredAgentSessionLogger }
) {
  return async ({
    record,
    providerSessionId: threadId
  }: {
    record: AgentSessionRecord
    providerSessionId: string
  }): Promise<'archived' | 'skipped' | 'failed'> => {
    const session = sessions.get(record.sessionId)
    if (
      !session ||
      session.ended ||
      session.connection.closed ||
      session.threadId !== threadId ||
      session.ephemeral
    ) {
      return 'skipped'
    }
    const { requestTimeoutMs, logger } = deps()
    return session.connection
      .request('thread/archive', { threadId }, { timeoutMs: requestTimeoutMs ?? 15_000 })
      .then(
        () => 'archived' as const,
        (error: unknown) => {
          logger?.warn('archiving a Codex background run failed', {
            scope: 'codex-background-archive',
            sessionId: record.sessionId,
            error
          })
          return 'failed' as const
        }
      )
  }
}
