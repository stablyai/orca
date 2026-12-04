import {
  agentPickerCatalogJobs,
  AgentPickerCatalogReadOwners,
  AgentPickerCatalogRetries,
  updateAgentPickerCatalog,
  type AgentPickerCatalogJob
} from './agent-picker-catalog-jobs'
import { shallow } from 'zustand/shallow'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  AgentPickerAcquisitionObserver as Observer,
  AgentPickerAcquisitionReads as Reads
} from './agent-picker-inventory-source'

/** Pending local IPC outlives observers; matching menus must retain its physical owner. */
const pending = new Map<string, AgentPickerAcquisition>()
type ReadKind = 'catalog' | 'refresh' | 'support'
type SupportRead = {
  state: 'queued' | 'pending' | 'settled'
  value?: AgentPickerEntry['structured']
}

class AgentPickerAcquisition {
  readonly observers = new Set<Observer>()
  entries: AgentPickerEntry[]
  settingsPending = false
  private demand?: AbortController
  // Closing or invalidating a picker withdraws demand, but the host still owns each sent read.
  private readonly outstanding = { catalog: 0, refresh: 0, support: 0 }
  private readonly catalogReads = new AgentPickerCatalogReadOwners()
  private queued: Record<ReadKind, Set<number>>
  private supports = new Map<number, SupportRead>()
  private jobs: AgentPickerCatalogJob[]
  private defaults: AgentPickerEntry[]
  private stopInvalidation?: () => void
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
        this.jobs = this.jobs.map((job) => ({ ...job }))
      }
      this.demand = new AbortController()
      this.stopInvalidation = this.reads.subscribeInvalidation?.(() => {
        this.jobs = this.jobs.map((job, index) => {
          if (this.reads.refreshOnInvalidation?.(this.entries[job.index]) === false) {
            return job
          }
          this.queued.refresh.delete(index)
          this.entries = updateAgentPickerCatalog(this.entries, job, {
            catalog: { origin: 'unknown' },
            catalogRead: 'pending'
          })
          this.queued.catalog.add(index)
          return { ...job }
        })
        this.publish()
        this.admit('catalog')
      })
      this.requeueCatalogs(
        (view) =>
          view.catalog.origin === 'unknown' ||
          view.catalogRead === 'failed' ||
          view.catalogRead === 'unsupported' ||
          view.catalog.unavailable !== undefined ||
          view.catalog.listingInProgress === true
      )
      for (const [i, read] of this.supports) {
        if (read.state === 'settled') {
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
    this.selectionChanged()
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
    return defaults.map((entry, i) => {
      const read = this.supports.get(i)
      const current = read && !(reopen && read.state === 'settled')
      const next = {
        ...entry,
        catalog: this.entries[i].catalog,
        catalogRead: this.entries[i].catalogRead,
        ...(read
          ? {
              structured: (current && read.value) || entry.structured,
              structuredDefaultsPending:
                !current ||
                read.state !== 'settled' ||
                (!read.value && entry.structuredDefaultsPending !== false)
            }
          : {})
      }
      return shallow(this.entries[i], next) ? this.entries[i] : next
    })
  }

  /** Reads an agent's models again while the picker stays open, as reopening it would; with
   *  `relist`, the host lists them again first. */
  retry(agent: string, relist = false) {
    if (this.observers.size) {
      this.requeueCatalogs((view) => view.agent === agent, relist)
      this.publish()
      this.admit('catalog')
    }
  }

  /** With `relist`, a read already running may answer from before the Refresh: it no longer counts. */
  private requeueCatalogs(matches: (view: AgentPickerEntry) => boolean, relist = false) {
    for (const [index, job] of this.jobs.entries()) {
      const view = this.entries[job.index]
      if ((relist || view.catalogRead !== 'pending') && matches(view)) {
        this.jobs[index] = relist ? { ...job, relist } : job
        this.queued.refresh.delete(index)
        this.queued.catalog.add(index)
        this.entries = updateAgentPickerCatalog(this.entries, job, { catalogRead: 'pending' })
      }
    }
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

  private async readCatalog(
    entry: AgentPickerEntry,
    index: number,
    wait: boolean,
    signal: AbortSignal
  ) {
    const job = this.jobs[index]
    // A Refresh waits for the listing it starts, or the answer is the catalog from before it.
    const catalog = await this.reads.catalog(entry, wait || !!job.relist, signal, job.relist)
    if (job !== this.jobs[index] || (signal.aborted && this.observers.size > 0) || !catalog) {
      return
    }
    delete job.relist
    // An open picker waits on a running listing, and again when a wait used its whole budget.
    const refresh =
      !signal.aborted &&
      this.observers.size > 0 &&
      (catalog.waitExpired === true || catalog.listingInProgress === true)
    if (refresh) {
      this.queued.refresh.add(index)
    }
    this.entries = updateAgentPickerCatalog(this.entries, job, {
      catalog,
      catalogRead: refresh ? 'pending' : 'settled'
    })
  }

  selectionChanged() {
    this.admit('catalog')
    this.admit('refresh')
  }

  private admit(kind: ReadKind) {
    if (!this.observers.size || !this.queued[kind].size) {
      return
    }
    const priorities = new Set([...this.observers].map((observer) => observer.selected()))
    const isSelected = (index: number) =>
      priorities.has(this.entries[kind === 'support' ? index : this.jobs[index].index].agent)
    while (this.observers.size && this.outstanding[kind] < 2 && this.queued[kind].size) {
      const usable = [...this.queued[kind]]
      const index = usable.find(isSelected) ?? usable[0]
      this.queued[kind].delete(index)
      this.outstanding[kind]++
      const entry = this.entries[kind !== 'support' ? this.jobs[index].index : index]
      if (kind === 'support') {
        this.supports.set(index, { state: 'pending' })
      }
      const job = this.jobs[index]
      const demand = this.demand!.signal
      const signal = kind === 'support' ? demand : this.catalogReads.start(kind, index, job, demand)
      const read =
        kind !== 'support'
          ? this.readCatalog(entry, index, kind === 'refresh', signal).catch((error: unknown) => {
              if (job === this.jobs[index] && !signal.aborted) {
                const retry = () => {
                  if (job === this.jobs[index] && !signal.aborted && this.observers.size) {
                    this.queued.catalog.add(index)
                    this.admit('catalog')
                  }
                }
                this.entries = updateAgentPickerCatalog(this.entries, job, {
                  catalogRead: this.retries.failed(error, job, this.observers.size > 0, retry)
                })
              }
            })
          : this.reads
              .support(entry)
              .catch(() => undefined)
              .then((value) => {
                this.supports.set(index, { state: 'settled', value })
                this.entries = this.project()
              })
      void read
        .catch(() => undefined)
        .then(() => {
          this.catalogReads.finish(signal)
          this.outstanding[kind]--
          this.publish()
          this.admit(kind)
          if (kind !== 'support') {
            this.admit(kind === 'catalog' ? 'refresh' : 'catalog')
          }
          this.retire()
        })
    }
    if (kind !== 'support' && [...this.queued[kind]].some(isSelected)) {
      this.catalogReads.cancelObsolete(kind, isSelected, (index, job) => {
        if (job === this.jobs[index]) {
          this.queued[kind].add(index)
        }
      })
    }
  }

  private retire() {
    const idle =
      !this.observers.size &&
      !this.settingsPending &&
      !Object.values(this.outstanding).some(Boolean)
    if (idle && pending.get(this.key) === this) {
      pending.delete(this.key)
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

export function notifyAgentPickerSelectionChanged(key: string) {
  pending.get(key)?.selectionChanged()
}

export function currentAgentPickerAcquisition(key: string) {
  const resource = pending.get(key)
  return resource?.currentEntries()
}
