import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import type { CrewRuntimeReaders } from '../../orchestration/crew/crew-runtime-watch'
import { existsSync } from 'node:fs'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { CrewChanges } from '../../orchestration/crew/crew-changes'
import { OrcaRuntimeWithWebhookOperations } from './webhook-operations'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { watchWorkerDockBackfillHost } from '../../orchestration/dock/worker-dock-delegation-wake'
import { workerDockSourceSessions } from '../../orchestration/dock/worker-dock-source'

export type RuntimeCrewReadModelHost = {
  crewRuntimeReaders: () => CrewRuntimeReaders
  getOrchestrationDb: () => OrchestrationDb | null
  hasUnboundOrchestrationDbFile: () => boolean
  runtimeId: string
  getStore: () => RuntimeStore | null
  crewChanges: Pick<CrewChanges, 'subscribeWithIdle'>
  crewStatusFreshness: Pick<CrewChanges, 'subscribe'>
  orchestrationDbChanges: Pick<CrewChanges, 'subscribe'>
  agentTransitions: Pick<AgentTransitionDetector, 'subscribe'>
  onClientEvent: (listener: (event: RuntimeClientEvent) => void) => () => void
}

type DockSourceListener = (db: OrchestrationDb | null, sources?: readonly string[]) => void

export abstract class OrcaRuntimeWithCrewOperations extends OrcaRuntimeWithWebhookOperations {
  abstract readonly agentTransitions: Pick<AgentTransitionDetector, 'subscribe'>

  declare private dockSourceListeners?: Set<DockSourceListener>

  watchWorkerDockSources(listener: DockSourceListener): () => void {
    const listeners = (this.dockSourceListeners ??= new Set())
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  private notifyDockSources(db: OrchestrationDb | null, sources?: readonly string[]): void {
    this.dockSourceListeners?.forEach((listener) => {
      try {
        listener(db, sources)
      } catch (error) {
        console.warn('[orchestration] notifying chat tabs failed', error)
      }
    })
  }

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
          const sources = db.workerDockSources.changedSources()
          this.notifyDockSources(db, sources)
          for (const source of sources) {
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
        this.notifyDockSources(null)
        // Invalidate any retained CrewReadModel host so it cannot query a closed SQLite handle.
        this.orchestrationDbChanges.notify()
        this.crewChanges.notify()
      }
    }
    const unwatchClose = db.onClose(() => teardown(true))
    this.unwatchCrewDb = () => teardown(false)
    // A replacement can already contain live workers without a single new write.
    this.notifyDockSources(db)
    this.orchestrationDbChanges.notify()
    this.crewChanges.notify()
    publishSources()
  }

  getCrewReadModelHost(): RuntimeCrewReadModelHost {
    return {
      crewRuntimeReaders: () => this.crewRuntimeReaders(),
      getOrchestrationDb: () => this._orchestrationDb,
      // Read only while no database is bound: a status wake must not stat the disk.
      hasUnboundOrchestrationDbFile: () =>
        !this._orchestrationDb && existsSync(this.orchestrationDbPath()),
      runtimeId: this.runtimeId,
      getStore: () => this.store,
      crewChanges: this.crewChanges,
      crewStatusFreshness: this.crewStatusFreshness,
      orchestrationDbChanges: this.orchestrationDbChanges,
      agentTransitions: this.agentTransitions,
      // Every list's terminals: a crew shows workers wherever they run.
      onClientEvent: (listener) => this.onClientEvent(listener, { tabLists: 'every' })
    }
  }
}
