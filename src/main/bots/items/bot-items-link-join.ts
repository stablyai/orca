// An item's links joined with live state, read-only: each linked Dispatch by its lineage's newest
// worker with its times and report, PRs and issues from the host's GitHub caches (PRs with the cache's
// own read time).
import {
  EVENT_ONLY_SCHEDULE,
  hasAutomationSchedule,
  type AutomationEventTrigger
} from '#shared/automation-event-triggers'
import { waitRunsAt } from '#shared/automation-once'
import type { AutomationLabelTrigger } from '#shared/automations/automation-wait-label'
import {
  botItemPrRefOfUrl,
  botItemPrUrl,
  type BotItemIssue,
  type BotItemLinkView,
  type BotItemPullRequest,
  type BotItemWorkerState
} from '#shared/bots/items/bot-items'
import type { Automation } from '#shared/automations/automation-definition'
import type { IssueInfo, PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { BotItemLinkRecord } from './bot-items-schema'
import type { BotWorkWorker } from '../work/bot-work-types'
import type { workspaceReader, BotWorkRuntime } from '../work/bot-work-runtime'
import { LinkedWorkerStates } from './bot-items-linked-worker-states'
import {
  OwnerDetailWork,
  readLinkedWorkersBounded,
  type ReadLinkedWorkersOptions,
  type WorkerRead
} from './bot-items-link-join-deadline'

export type { ReadLinkedWorkersOptions, WorkerRead }

type CacheRecord<T> = Readonly<Record<string, { data: T | null; fetchedAt: number }>>

export type BotItemGitHubCache = () => { pr: CacheRecord<PRInfo>; issue: CacheRecord<IssueInfo> }

/** The host's automations, read on use. */
export type BotItemAutomations = () => readonly (Pick<
  Automation,
  'id' | 'name' | 'enabled' | 'on'
> &
  Partial<Pick<Automation, 'once' | 'bot' | 'createdAt' | 'dtstart' | 'nextRunAt'>>)[]

type AutomationsById = ReadonlyMap<string, ReturnType<BotItemAutomations>[number]>

type CacheEntry<T> = { data: T; fetchedAt: number }

/** Each URL's newest entry, a merged one before any other, since merged can't change. Indexed once per
 *  cache record instead of scanned per link: the host replaces a record on each write, so an index
 *  kept per record object stays current. */
function urlIndex<T extends { url: string; state: string }>(key: (url: string) => string) {
  const indexes = new WeakMap<object, Map<string, CacheEntry<T>>>()
  return (record: CacheRecord<T>): ReadonlyMap<string, CacheEntry<T>> => {
    let index = indexes.get(record)
    if (!index) {
      index = new Map()
      for (const entry of Object.values(record)) {
        if (!entry.data) {
          continue
        }
        const url = key(entry.data.url)
        const known = index.get(url)
        if (
          !known ||
          (known.data.state !== 'merged' &&
            (entry.data.state === 'merged' || entry.fetchedAt > known.fetchedAt))
        ) {
          index.set(url, { data: entry.data, fetchedAt: entry.fetchedAt })
        }
      }
      indexes.set(record, index)
    }
    return index
  }
}

const prsByUrl = urlIndex<PRInfo>((url) => url.toLowerCase())
const issuesByUrl = urlIndex<IssueInfo>((url) => url.toLowerCase())

function cachedPr(
  ref: string,
  { data, fetchedAt }: CacheEntry<PRInfo>
): Extract<BotItemPullRequest, { shown: true }> {
  return {
    shown: true,
    ref,
    number: data.number,
    url: data.url,
    state: data.state,
    checks: data.checksStatus ?? null,
    review: data.reviewDecision ?? null,
    title: data.title,
    checkedAt: fetchedAt
  }
}

export class BotItemLinkJoin {
  get phases() {
    return this.states.phases
  }
  private readonly states: LinkedWorkerStates
  private readonly detail = new OwnerDetailWork()

  constructor(
    private readonly workRuntime: BotWorkRuntime,
    private readonly githubCache: BotItemGitHubCache,
    private readonly automations: BotItemAutomations = () => []
  ) {
    this.states = new LinkedWorkerStates(workRuntime)
  }

  /** Each linked Dispatch's worker in one batch, so a follow-up still shows on the item.
   *  `pullRequests: false` skips the workspace and PR reads, for a caller that only needs states. */
  readLinkedWorkers(
    refs: readonly string[],
    options: ReadLinkedWorkersOptions = {}
  ): Promise<Map<string, WorkerRead>> {
    return readLinkedWorkersBounded(
      {
        states: this.states,
        detail: this.detail,
        workRuntime: this.workRuntime,
        workerPr: (worker, readWorkspace, openPrOnly) =>
          this.workerPr(worker, readWorkspace, openPrOnly)
      },
      refs,
      options
    )
  }

  /** Batch-reads each Dispatch's worker, reusing cached finished local workers without reports. */
  async readWorkers(dispatchIds: readonly string[]): Promise<Map<string, BotWorkWorker | null>> {
    const unique = [...new Set(dispatchIds)]
    if (unique.length === 0) {
      return new Map()
    }
    const snapshot = await this.states.readStates(unique, false, false)
    const workers = new Map<string, BotWorkWorker | null>()
    for (const [id, state] of snapshot.states) {
      workers.set(id, state?.worker ?? null)
    }
    setImmediate(() => {
      try {
        snapshot.keep()
      } catch (error) {
        console.warn('[bots] work: could not keep worker states', error)
      }
    })
    return workers
  }

  /** Lightweight link views for close-guard and passive-close checks: skips worker report reads. */
  async readCloseGuardLinkViews(
    links: readonly BotItemLinkRecord[],
    { pullRequests = true, openPrOnly = true } = {}
  ): Promise<BotItemLinkView[]> {
    const refs = links.flatMap((link) => (link.kind === 'dispatch' ? [link.ref] : []))
    const workers = await this.readLinkedWorkers(refs, {
      pullRequests,
      openPrOnly,
      includeReports: false
    })
    const automationsById = this.automationsById(links)
    return links.map((link) => this.linkView(link, workers.get(link.ref), automationsById))
  }

  /** One read of the host's automations for all of `links`: each read copies and sorts them all. */
  automationsById(links: readonly BotItemLinkRecord[]): AutomationsById | undefined {
    return links.some((link) => link.kind === 'automation')
      ? new Map(this.automations().map((entry) => [entry.id, entry]))
      : undefined
  }

  /** A write to these Dispatches' rows, or a paired server's verdict on them: their kept reads go (all, on
   *  a deletion), and a read running now keeps nothing it read. */
  workersWritten(dispatchIds: readonly string[] = [], deleted = false): void {
    this.detail.invalidate()
    this.states.noteWrite(dispatchIds, deleted)
  }

  /** Server-hosted work shows no PR state until a remote PR read exists. */
  private workerPr(
    worker: BotWorkWorker,
    readWorkspace: ReturnType<typeof workspaceReader>,
    openPrOnly = false
  ): Promise<BotItemPullRequest | null> {
    if (worker.host !== 'local') {
      return Promise.resolve({ shown: false, reason: 'server' })
    }
    return readWorkspace(worker, {
      prOnly: true,
      openPrOnly,
      skipGoneCheck: true
    }).then(
      (workspace): BotItemPullRequest | null => {
        const pr = workspace && workspace !== 'gone' ? workspace.pullRequest : null
        if (!pr) {
          return null
        }
        const ref = botItemPrRefOfUrl(pr.url) ?? pr.url
        const { worktreeId } = worker
        const cached = this.cacheEntryByUrl(pr.url)
        // The branch's own entry can be older than another entry of the same pull request.
        return cached
          ? { ...cachedPr(ref, cached), worktreeId }
          : {
              shown: true,
              ref,
              number: pr.number,
              url: pr.url,
              state: pr.state,
              checks: pr.checks,
              review: pr.review,
              title: null,
              checkedAt: null,
              worktreeId
            }
      },
      () => null
    )
  }

  /** Changes with what the cache says of these pull requests, and when it learns of a new one. */
  prFacts(urls: readonly string[]): string {
    const states = urls.map((url) => {
      const pr = this.cacheEntryByUrl(url)?.data
      return [pr?.state, pr?.checksStatus]
    })
    return JSON.stringify([prsByUrl(this.githubCache().pr).size, ...states])
  }

  private cacheEntryByUrl(url: string): CacheEntry<PRInfo> | null {
    return prsByUrl(this.githubCache().pr).get(url.toLowerCase()) ?? null
  }

  /** A `pr:` link with no worker, matched against the cache by URL; no match shows a plain link. */
  private explicitPr(ref: string): BotItemPullRequest | null {
    const url = botItemPrUrl(ref)
    const entry = url ? this.cacheEntryByUrl(url) : null
    return entry ? cachedPr(ref, entry) : null
  }

  /** A GitHub issue link's title and state, when the issue cache has read it. */
  private cachedIssue(url: string): BotItemIssue | null {
    const match =
      /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)(?:[/?#].*)?$/i.exec(
        url.trim()
      )
    if (!match) {
      return null
    }
    const canonical = `https://github.com/${match[1]}/issues/${match[2]}`.toLowerCase()
    const entry = issuesByUrl(this.githubCache().issue).get(canonical)
    return entry ? { title: entry.data.title, state: entry.data.state } : null
  }

  linkView(
    link: BotItemLinkRecord,
    read: WorkerRead | undefined,
    automationsById?: AutomationsById
  ): BotItemLinkView {
    switch (link.kind) {
      case 'dispatch': {
        const worker = read?.worker ?? null
        const state = read ? workerState(worker) : 'unknown'
        return {
          kind: 'dispatch',
          ref: link.ref,
          latest: worker && worker.dispatchId !== link.ref ? worker.dispatchId : null,
          title: worker?.title ?? null,
          state,
          ...(state === 'working' && worker?.turnEnded ? { idle: true as const } : {}),
          ...(worker?.agent ? { agent: worker.agent } : {}),
          // A paired server's released worker also has no handle, though it ran.
          ...(worker?.startFailed && worker.host === 'local'
            ? { neverStarted: true as const }
            : {}),
          host: worker?.hostName ?? (worker && worker.host !== 'local' ? worker.host : null),
          ...(worker && worker.host && worker.host !== 'local'
            ? { hostEnvironmentId: worker.host }
            : {}),
          startedAt: worker?.startedAt ?? null,
          settledAt: worker?.settledAt ?? null,
          report: read?.report ?? null,
          reason: read?.reason ?? null,
          pr: read?.pr ?? null
        }
      }
      case 'pr':
        return { kind: 'pr', ref: link.ref, pr: this.explicitPr(link.ref) }
      case 'url': {
        // A PR URL kept as a plain link is still that PR, with its cached state.
        const pr = botItemPrRefOfUrl(link.ref)
        if (pr) {
          return { kind: 'pr', ref: pr, pr: this.explicitPr(pr) }
        }
        const issue = this.cachedIssue(link.ref)
        return issue ? { kind: 'url', ref: link.ref, issue } : { kind: 'url', ref: link.ref }
      }
      case 'file':
        return { kind: link.kind, ref: link.ref }
      case 'item':
        return { kind: link.kind, ref: link.ref }
      case 'automation': {
        // A wait is deleted once it has run, so a gone one wakes nobody.
        const automation = automationsById
          ? automationsById.get(link.ref)
          : this.automations().find((entry) => entry.id === link.ref)
        const wakesAt = automation?.enabled === true ? automationWakesAt(automation) : undefined
        return {
          kind: 'automation',
          ref: link.ref,
          name: automation?.name ?? null,
          active: automation?.enabled === true,
          ...(automation?.on?.length ? { on: automation.on.map(labelTrigger) } : {}),
          ...(wakesAt !== undefined ? { wakesAt } : {})
        }
      }
    }
  }
}

function workerState(worker: BotWorkWorker | null): BotItemWorkerState {
  if (!worker) {
    return 'missing'
  }
  if (worker.startFailed) {
    return 'failed'
  }
  if (worker.stopped) {
    return 'stopped'
  }
  return worker.state === 'unverifiable' ? 'unknown' : worker.state
}

function labelTrigger(trigger: AutomationEventTrigger): AutomationLabelTrigger {
  return {
    source: trigger.source,
    event: trigger.event,
    ...('subject' in trigger && trigger.subject ? { subject: trigger.subject } : {})
  }
}

function automationWakesAt(
  automation: Partial<Pick<Automation, 'once' | 'bot' | 'createdAt' | 'dtstart' | 'nextRunAt'>>
): number | undefined {
  if (automation.once) {
    const due = waitRunsAt(automation)
    return due !== undefined && Number.isFinite(due) && due > 0 ? due : undefined
  }
  if (
    typeof automation.dtstart === 'number' &&
    hasAutomationSchedule({ dtstart: automation.dtstart }) &&
    typeof automation.nextRunAt === 'number' &&
    Number.isFinite(automation.nextRunAt) &&
    automation.nextRunAt > 0 &&
    automation.nextRunAt < EVENT_ONLY_SCHEDULE.dtstart
  ) {
    return automation.nextRunAt
  }
  return undefined
}
