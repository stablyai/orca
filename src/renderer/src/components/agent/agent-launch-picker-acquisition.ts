import {
  advanceAgentPickerJobModel,
  agentPickerCatalogJobs,
  agentPickerCatalogNeedsRead,
  AgentPickerCatalogRetries,
  clearAgentPickerJobDemand,
  createAgentPickerInFlight,
  demandAgentPickerJobModel,
  projectAgentPickerEntries,
  requeueAgentPickerCatalogs,
  resetAgentPickerJob,
  updateAgentPickerCatalog,
  type AgentPickerCatalogJob,
  type AgentPickerSupportRead
} from './agent-picker-catalog-jobs'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { optionCatalogAgent } from '../../../../shared/agent-session/options/option-catalog-agent'
import type {
  AgentPickerAcquisitionObserver as Observer,
  AgentPickerAcquisitionReads as Reads
} from './agent-picker-inventory-source'

/** Pending local IPC outlives observers; matching menus must retain its physical owner. */
const pending = new Map<string, AgentPickerAcquisition>()
type ReadKind = 'catalog' | 'refresh' | 'support'

class AgentPickerAcquisition {
  readonly observers = new Set<Observer>()
  entries: AgentPickerEntry[]
  settingsPending = false
  private demand?: AbortController
  private inFlight = createAgentPickerInFlight()
  private queued: Record<ReadKind, Set<number>>
  private supports = new Map<number, AgentPickerSupportRead>()
  private jobs: AgentPickerCatalogJob[]
  private defaults: AgentPickerEntry[]
  private stopInvalidation?: () => void
  private physicalCatalogs = 0
  private retries = new AgentPickerCatalogRetries()

  constructor(
    readonly key: string,
    private initial: AgentPickerEntry[],
    private reads: Reads
  ) {
    this.entries = initial
    this.jobs = agentPickerCatalogJobs(initial)
    for (const job of this.jobs) {
      this.entries = updateAgentPickerCatalog(this.entries, job, { catalogRead: 'pending' })
    }
    this.defaults = initial
    for (const [i, entry] of initial.entries()) {
      if (entry.structuredDefaultsPending) {
        this.supports.set(i, { state: 'queued' })
      }
    }
    this.queued = {
      catalog: new Set(this.jobs.map((_, index) => index)),
      refresh: new Set(),
      support: new Set(this.supports.keys())
    }
  }

  observe(observer: Observer) {
    const first = this.observers.size === 0
    this.observers.add(observer)
    if (first) {
      if (this.demand) {
        this.jobs = this.jobs.map(resetAgentPickerJob)
      }
      this.demand = new AbortController()
      this.inFlight = { ...createAgentPickerInFlight(), support: this.inFlight.support }
      this.stopInvalidation = this.reads.subscribeInvalidation?.((agents) => {
        const match = (v: AgentPickerEntry) =>
          this.reads.refreshOnInvalidation?.(v) !== false &&
          (!agents || agents.has(optionCatalogAgent(v.agent)))
        this.requeueCatalogs(match, 'invalidate')
        this.publish()
        this.admit('catalog')
      })
      this.requeueCatalogs(agentPickerCatalogNeedsRead)
      for (const [i, read] of this.supports) {
        if (read.state === 'settled' || read.state === 'failed') {
          this.supports.set(i, { state: 'queued' })
          this.queued.support.add(i)
        }
      }
      if (!this.settingsPending && this.reads.settings) {
        this.defaults = this.initial
        this.readSettings(this.reads.settings)
      }
      this.entries = this.project()
    }
    observer.publish(this.entries)
    this.admit('catalog')
    this.admit('refresh')
    this.admit('support')
    return () => {
      this.observers.delete(observer)
      if (!this.observers.size) {
        this.demand?.abort()
        this.retries.cancel()
        this.stopInvalidation?.()
        this.stopInvalidation = undefined
        this.queued.refresh.clear()
        this.jobs.forEach((_, index) => this.queued.catalog.add(index))
      }
      this.retire()
    }
  }

  private publish() {
    for (const observer of this.observers) {
      observer.publish(this.entries)
    }
  }

  private project(reopen = false) {
    const defaults =
      reopen && this.reads.settings && !this.settingsPending ? this.initial : this.defaults
    return projectAgentPickerEntries(defaults, this.entries, this.supports, reopen)
  }

  /** Reads an agent's models again while the picker stays open, as reopening it would; with
   *  `relist`, the host lists them again first. */
  retry(agent: string, relist = false) {
    if (this.observers.size) {
      this.requeueCatalogs((view) => view.agent === agent, relist ? 'relist' : undefined)
      this.publish()
      this.admit('catalog')
    }
  }

  /** Probes one unobserved model's efforts on demand without clearing the visible model list. */
  demandModel(agent: string, model: string) {
    if (!this.observers.size || this.reads.canDiscoverEfforts === false) {
      return
    }
    const index = demandAgentPickerJobModel(this.entries, this.jobs, agent, model)
    if (index === -1) {
      return
    }
    this.queued.refresh.delete(index)
    this.queued.catalog.add(index)
    this.admit('catalog')
  }

  /** With `relist`, a read already running may answer from before the Refresh: it no longer counts. */
  private requeueCatalogs(
    matches: (view: AgentPickerEntry) => boolean,
    mode?: 'relist' | 'invalidate'
  ) {
    const { entries, jobs, queued, inFlight } = this
    this.entries = requeueAgentPickerCatalogs(entries, jobs, queued, matches, mode, inFlight)
  }

  currentEntries() {
    // Pending sibling I/O owns its request, never renewed authority for completed defaults.
    return this.observers.size ? this.entries : this.project(true)
  }

  private readSettings(read: NonNullable<Reads['settings']>) {
    this.settingsPending = true
    void read()
      .catch(() => undefined)
      .then((entries) => {
        if (entries) {
          this.defaults = entries
        }
        this.settingsPending = false
        this.entries = this.project()
        this.publish()
        this.retire()
      })
  }

  private async readCatalog(entry: AgentPickerEntry, index: number, wait: boolean) {
    const job = this.jobs[index]
    const signal = this.demand!.signal
    // A Refresh waits for the listing it starts, or the answer is the catalog from before it.
    const catalog = await this.reads.catalog(
      entry,
      wait || !!job.relist,
      signal,
      job.relist,
      job.selectedModel
    )
    if (job !== this.jobs[index] || (signal.aborted && this.observers.size > 0)) {
      return
    }
    if (!catalog) {
      clearAgentPickerJobDemand(job)
      return
    }
    delete job.relist
    // An open picker waits on a running listing, and again when a wait used its whole budget.
    const refresh =
      !signal.aborted &&
      this.observers.size > 0 &&
      (catalog.waitExpired === true || catalog.listingInProgress === true)
    this.entries = updateAgentPickerCatalog(this.entries, job, {
      catalog,
      catalogRead: refresh ? 'pending' : 'settled'
    })
    if (refresh) {
      this.queued.refresh.add(index)
    } else if (advanceAgentPickerJobModel(this.entries, this.jobs, index)) {
      this.queued.catalog.add(index)
    }
  }

  private admit(kind: ReadKind) {
    while (this.observers.size && this.inFlight[kind].size < 2 && this.queued[kind].size) {
      const usable = [...this.queued[kind]]
      const priorities = [...this.observers].map((o) => o.selected())
      const index =
        usable.find((index) =>
          priorities.includes(
            this.entries[kind !== 'support' ? this.jobs[index].index : index].agent
          )
        ) ?? usable[0]
      if (index === undefined) {
        break
      }
      this.queued[kind].delete(index)
      const entry = this.entries[kind !== 'support' ? this.jobs[index].index : index]
      const job = this.jobs[index]
      const token = kind === 'support' ? {} : job
      this.inFlight[kind].add(token)
      if (kind === 'support') {
        this.supports.set(index, { state: 'pending' })
      } else {
        this.physicalCatalogs++
      }
      const signal = this.demand!.signal
      const read =
        kind !== 'support'
          ? this.readCatalog(entry, index, kind === 'refresh').catch((error: unknown) => {
              if (job === this.jobs[index] && !signal.aborted) {
                const retry = () => {
                  if (job === this.jobs[index] && !signal.aborted && this.observers.size) {
                    this.queued.catalog.add(index)
                    this.admit('catalog')
                  }
                }
                const catalogRead = this.retries.failed(error, job, this.observers.size > 0, retry)
                if (catalogRead !== 'pending') {
                  clearAgentPickerJobDemand(job)
                }
                this.entries = updateAgentPickerCatalog(this.entries, job, { catalogRead })
              }
            })
          : this.reads.support(entry).then(
              (value) => {
                this.supports.set(index, { state: 'settled', value })
                this.entries = this.project()
              },
              () => {
                this.supports.set(index, { state: 'failed' })
                this.entries = this.project()
              }
            )
      void read
        .catch(() => undefined)
        .then(() => {
          this.inFlight[kind].delete(token)
          if (kind !== 'support') {
            this.physicalCatalogs--
          }
          this.publish()
          this.admit(kind)
          if (kind !== 'support') {
            this.admit(kind === 'catalog' ? 'refresh' : 'catalog')
          }
          this.retire()
        })
    }
  }

  private retire() {
    const idle = !this.observers.size && !this.settingsPending && !this.physicalCatalogs
    if (idle && !this.inFlight.support.size && pending.get(this.key) === this) {
      pending.delete(this.key)
    }
  }

  diagnostics() {
    return {
      observers: this.observers.size,
      settings: Number(this.settingsPending),
      catalog: this.inFlight.catalog.size,
      refresh: this.inFlight.refresh.size,
      support: this.inFlight.support.size
    }
  }
}

export function observeAgentPickerAcquisition(
  key: string,
  entries: AgentPickerEntry[],
  reads: Reads,
  observer: Observer
) {
  let resource = pending.get(key)
  if (!resource) {
    resource = new AgentPickerAcquisition(key, entries, reads)
    pending.set(key, resource)
  }
  return resource.observe(observer)
}

export function retryAgentPickerCatalog(key: string, agent: string, relist = false) {
  pending.get(key)?.retry(agent, relist)
}

export function demandAgentPickerModelEfforts(key: string, agent: string, model: string) {
  pending.get(key)?.demandModel(agent, model)
}

export function currentAgentPickerAcquisition(key: string) {
  const resource = pending.get(key)
  return resource?.currentEntries()
}

export function agentPickerAcquisitionDiagnostics() {
  return [...pending.values()].map((resource) => ({ key: resource.key, ...resource.diagnostics() }))
}
