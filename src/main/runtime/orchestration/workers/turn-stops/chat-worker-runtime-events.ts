import type { OrcaRuntimeWithGetPtyRecordForPaneKey } from '../../mailbox/routing/terminal-pane-mail-routing'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import type {
  StructuredAgentSessionIdleDeath,
  StructuredAgentSessionRequestFailure
} from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { AdmittedMessage } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import {
  reportChatWorkerClosedByUser,
  reportChatWorkerProviderDeath
} from './chat-worker-provider-death'
import { RuntimeStructuredAgentHost } from '../../../agent-session/installation/runtime-structured-agent-host'
import { readStructuredAgentSessionRecord } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createChatOrcaSessionIdResolver } from '../../addressing/session-lineage/canonical-orca-session-id'
import {
  holdsOnlyRepairMail,
  settleEndedChat,
  settleEndedChats,
  type EndedChatSkips
} from '../lifecycle/ended-chat'
import { readRepairMailWith } from '../../mailbox/structured-pointer/restored-mail-admission'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { collectMigratedFolderWorktreePairs } from '../../../session-tabs/chat/migrated-folder-workspace-rekey'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import { agentSessionRunPlacement } from '../../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { providerRelayRoute } from '../../../../provider-relay/provider-relay-route'
import {
  sharedRelayVerdict,
  type ChatWorkerRunVerdict as RunVerdict
} from './chat-worker-relay-verdicts'

/** A refused restart proves nothing until the lease is adjudicated and no owner handoff (a start
 *  proving itself, or recovery of one it could not stop) is under way. Its run fence names the run. */
function chatWorkerSettledRun(sessionId: string): number | null {
  const lease = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.lease
  return lease !== undefined &&
    !lease.unreconciled &&
    lease.claimStatus !== 'conflicted' &&
    lease.handoffStage === null
    ? lease.runtimeFence
    : null
}

/** Never starts or asks an agent. `exited` only on positive proof: nothing runs it here (no attached
 *  agent, no start under way), and either the host recorded its last owner's death or its relay is
 *  proven gone. A released owner with no death evidence (recovery that couldn't prove it gone) is
 *  unverifiable. */
async function chatWorkerRunLiveness(sessionId: string): Promise<RunVerdict> {
  const host = getStructuredAgentSessionHost()
  const record = readStructuredAgentSessionRecord(sessionId)
  const lease = host?.deps.store.getRecord(sessionId)?.lease
  const run = chatWorkerSettledRun(sessionId)
  if (!host || !record || !lease || run === null) {
    return 'unverifiable'
  }
  if (host.agentRunning(sessionId)) {
    return 'live'
  }
  const placement = agentSessionRunPlacement(record)
  if (placement?.kind !== 'relayed') {
    return lease.deathEvidence !== null ? 'exited' : 'unverifiable'
  }
  // Without a route the relay check answers gone before asking its daemon, which may still run it.
  if (!providerRelayRoute()) {
    return 'unverifiable'
  }
  // Keyed by run: a newer run of this chat never reads an earlier run's verdict.
  return sharedRelayVerdict(`${sessionId}:${run}:${placement.fence}:${placement.relayId}`, () =>
    import('../../../../provider-relay/app-provider-relays')
      .then(({ providerRelayRunLiveness }) => providerRelayRunLiveness(record, { observe: true }))
      .then((relay): RunVerdict =>
        relay === 'gone' ? 'exited' : relay === 'kept' ? 'live' : 'unverifiable'
      )
      .catch((): RunVerdict => 'unverifiable')
  )
}

export abstract class RuntimeChatWorkerEvents extends RuntimeStructuredAgentHost {
  abstract onStructuredSessionStatusForMail(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionStatusForMail']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionStatusForMail']>

  abstract onStructuredSessionTabHidden(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionTabHidden']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionTabHidden']>

  abstract structuredChatMailOwed(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['structuredChatMailOwed']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['structuredChatMailOwed']>

  /** A message a chat took; the connector seam keeps its turn's source for the chat's thread. */
  abstract onChatMessageAdmitted(message: AdmittedMessage): void

  /** A chat worker whose request settled failed tells the Run that dispatched it; a bot, its senders. */
  onStructuredRequestFailureForErrorMail(failure: StructuredAgentSessionRequestFailure): void {
    void escalateChatWorkerError(failure, this.workerTurnStopReportDeps, {
      runtimeId: this.getRuntimeId(),
      settledRun: chatWorkerSettledRun,
      runLiveness: chatWorkerRunLiveness,
      idleNow: (sessionId) =>
        chatWorkerSettledRun(sessionId) !== null &&
        getStructuredAgentSessionHost()?.agentRunning(sessionId) === false
    })
    this.botSessions.requestFailed(failure)
  }

  /** A chat worker whose provider died between turns tells the Run that dispatched it. */
  onStructuredIdleProviderDeathForMail(death: StructuredAgentSessionIdleDeath): void {
    reportChatWorkerProviderDeath(death, this.workerTurnStopReportDeps)
  }

  /** A chat worker a person closed mid-work fails its Dispatch and tells the Run, as a closed terminal does. */
  onStructuredUserClosedProviderForMail(closed: { sessionId: string; fence: number }): void {
    reportChatWorkerClosedByUser(closed, this.getRuntimeId(), this.workerTurnStopReportDeps)
    this.settleEndedChat(closed.sessionId)
  }

  private endedChatsReadable = false
  private endedChatsPass: { db: OrchestrationDb; done: Promise<void> } | null = null

  /** The chat host is installed with its saved chats read: what ended before this start settles,
   *  then restored mail may be offered. */
  async settleEndedChatsAtStart(): Promise<void> {
    this.endedChatsReadable = true
    readRepairMailWith((mailbox) => {
      const db = this._orchestrationDb
      return db !== null && !db.isClosed && holdsOnlyRepairMail(db, mailbox)
    })
    try {
      // One not open yet settles as it opens; one opened only for receipts starts its services first.
      if (this._orchestrationDb) {
        this.getExistingOrchestrationDb()
      }
      // A database replaced meanwhile has its own pass.
      for (let pass = this.settleEndedChats(); pass;) {
        await pass
        const next = this.settleEndedChats()
        pass = next === pass ? null : next
      }
    } catch (error) {
      console.warn('[orchestration] ended chats were not settled at start', error)
    }
  }

  /** The quiet pass, once per database once its chats are readable; null when none runs. */
  protected settleEndedChats(): Promise<void> | null {
    const db = this._orchestrationDb
    const skip = this.endedChatsReadable && db && !isHostShuttingDown() && this.endedChatSkips()
    if (!db || !skip) {
      return null
    }
    if (this.endedChatsPass?.db !== db) {
      const current = () => this._orchestrationDb === db && !db.isClosed && !isHostShuttingDown()
      const deliverRestored = (mailbox: string) =>
        void this.orchestrationMailboxNotifications.deliverRestoredForHandle(mailbox)
      const deps = this.workerTurnStopReportDeps
      const done = settleEndedChats(db, this.getRuntimeId(), deps, skip, current, deliverRestored)
      this.endedChatsPass = {
        db,
        done: done.catch((error) => console.warn('[orchestration] ended chats not settled', error))
      }
    }
    return this.endedChatsPass.done
  }

  /** A chat a hint says ended, settled now. */
  protected settleEndedChat(sessionId: string): void {
    const db = this._orchestrationDb
    const skip = this.endedChatsReadable && db && !isHostShuttingDown() && this.endedChatSkips()
    if (db && skip) {
      const root = createChatOrcaSessionIdResolver()(sessionId)
      settleEndedChat(db, this.getRuntimeId(), root, this.workerTurnStopReportDeps, skip)
    }
  }

  /** Null while the bot list can't be read: a bot's chat is never settled as a plain one. */
  private endedChatSkips(): EndedChatSkips | null {
    const store = this.store
    const bots = store?.getBots?.()
    if (!store || !bots) {
      return null
    }
    const renamed = new Set(collectMigratedFolderWorktreePairs(store).map(([prior]) => prior))
    return {
      botHome: (workspaceId) => botOfHomeWorkspace(bots, workspaceId) !== null,
      renamed: (workspaceId) => renamed.has(workspaceId)
    }
  }
}
