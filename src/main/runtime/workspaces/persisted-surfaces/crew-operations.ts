import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { CrewChanges } from '../../orchestration/crew/crew-changes'
import type {
  CrewTerminalIdentityReader,
  RuntimeOrchestrationSenderNames
} from '../../orchestration/mailbox/senders/runtime-orchestration-sender-names'
import { OrcaRuntimeWithWebhookOperations } from './webhook-operations'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { watchWorkerDockBackfillHost } from '../../orchestration/dock/worker-dock-delegation-wake'
import { workerDockSourceSessions } from '../../orchestration/dock/worker-dock-source'

export type RuntimeCrewReadModelHost = {
  getOrchestrationDb: () => OrchestrationDb | null
  runtimeId: string
  orchestrationDbChanges: Pick<CrewChanges, 'subscribe'>
  orchestrationSenderNames: Pick<RuntimeOrchestrationSenderNames, 'captureCrewInputs'>
  openTerminalIdentityRead: () => CrewTerminalIdentityReader
}

export abstract class OrcaRuntimeWithCrewOperations extends OrcaRuntimeWithWebhookOperations {
  private unwatchCrewDb: (() => void) | undefined
  // Not a field initializer: a base constructor can bind the database before this class's fields run.
  declare private orchestrationDbChangesSlot: CrewChanges | undefined
  /** The orchestration database's own changes (Runs, Dispatches, mail), without terminal identity's. */
  private get orchestrationDbChanges(): CrewChanges {
    return (this.orchestrationDbChangesSlot ??= new CrewChanges())
  }

  protected bindCrewChanges(db: OrchestrationDb): void {
    this.unwatchCrewDb?.()
    let closed = false
    let queued = false
    const publishSources = () => {
      if (closed || queued || !db.workerDockSources.hasChanges) {
        return
      }
      queued = true
      queueMicrotask(() => {
        queued = false
        if (closed) {
          return
        }
        try {
          if (db.db.isTransaction) {
            return
          }
          const host = getStructuredAgentSessionHost()
          for (const source of db.workerDockSources.changedSources()) {
            if (closed) {
              return
            }
            let sessions: string[]
            try {
              // A cleared chat shows a later session of the source's lineage.
              sessions = workerDockSourceSessions(source)
            } catch (error) {
              console.warn('[orchestration] resolving worker dock source sessions failed', error)
              sessions = [source]
            }
            for (const sessionId of sessions) {
              if (closed) {
                return
              }
              try {
                host?.publishBackgroundTasks(sessionId)
              } catch (error) {
                console.warn('[orchestration] publishing background tasks failed', error)
              }
            }
          }
        } catch (error) {
          console.warn('[orchestration] publishing worker dock sources failed', error)
        }
      })
    }
    const unwatchSources = db.workerDockSources.watch(publishSources)
    // Earlier bot handoffs are backfilled once the chats' lineage is loaded, then their islands look again.
    const unwatchBackfill = watchWorkerDockBackfillHost(db)
    const unwatchDb = db.crewChanges.subscribe((facets) => {
      if (closed) {
        return
      }
      publishSources()
      this.orchestrationDbChanges.notify(facets)
      this.crewChanges.notify(facets)
    })
    const teardown = (notify: boolean) => {
      if (closed) {
        return
      }
      closed = true
      unwatchClose()
      unwatchSources()
      unwatchDb()
      unwatchBackfill()
      if (notify) {
        this.orchestrationDbChanges.notify()
        this.crewChanges.notify()
      }
    }
    const unwatchClose = db.onClose(() => teardown(true))
    this.unwatchCrewDb = () => teardown(false)
    this.orchestrationDbChanges.notify()
    this.crewChanges.notify()
    publishSources()
  }

  getCrewReadModelHost(): RuntimeCrewReadModelHost {
    return {
      getOrchestrationDb: () => this._orchestrationDb,
      runtimeId: this.runtimeId,
      orchestrationDbChanges: this.orchestrationDbChanges,
      orchestrationSenderNames: this.orchestrationSenderNames,
      openTerminalIdentityRead: () => {
        const context = this.createTerminalIdentityReadContext()
        return {
          getTerminalPaneKey: (handle) => this.getTerminalPaneKey(handle, context),
          getProcessIncarnation: (handle) => this.getTerminalProcessIncarnation(handle, context),
          getHostScope: (handle) =>
            JSON.stringify(
              this.getOrchestrationDispatchAuthority(handle, context)?.hostScope || undefined
            ) ?? null
        }
      }
    }
  }
}
