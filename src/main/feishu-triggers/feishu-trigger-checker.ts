import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import {
  FeishuReadError,
  type FeishuAccount,
  type FeishuApi,
  type FeishuFeed,
  type FeishuPage,
  type FeishuWindow
} from './feishu-lark-cli'
import {
  feishuFeeds,
  feishuMessageText,
  feishuRunEvent,
  feishuTargets,
  matchesFeishuMessage,
  type FeishuAutomation,
  type FeishuBot,
  type FeishuTarget
} from './feishu-trigger-match'
import type {
  FeishuFeedState,
  FeishuProfileState,
  FeishuTriggerState
} from './feishu-trigger-state'

const OVERLAP_MS = 60_000
const MAX_CATCH_UP_MS = 60 * 60_000
// A page takes up to two upstream requests: search + mget, or root lookup + thread listing.
const PAGES_PER_PROFILE = 10
const MAX_REMEMBERED_FIRES = 500

type FeedTargets = { feed: FeishuFeed; targets: FeishuTarget[] }
type CheckedPage = {
  feed: FeedTargets
  state: FeishuFeedState
  window: FeishuWindow
  page: FeishuPage
}
type Backoff = { until: number; failures: number }

export type FeishuTriggerCheckerDeps = {
  automations(): readonly FeishuAutomation[]
  bots(): readonly FeishuBot[]
  api(profile: string | undefined, signal: AbortSignal): FeishuApi
  runForEvent(automationId: string, event: AutomationRunEvent): Promise<unknown>
  readState(): Promise<FeishuTriggerState>
  writeState(state: FeishuTriggerState): Promise<void>
  now(): number
}

const identityOf = ({ appId, ownerId, brand }: FeishuAccount) => `${brand}:${appId}:${ownerId}`
const listenerKey = ({ botId, automationId, rule }: FeishuTarget) =>
  JSON.stringify([
    botId,
    automationId,
    rule.id,
    rule.event,
    rule.in,
    rule.from,
    rule.subject,
    rule.textContains
  ])

function feedsFor(targets: FeishuTarget[]): Map<string, FeedTargets> {
  const feeds = new Map<string, FeedTargets>()
  for (const target of targets) {
    for (const feed of feishuFeeds(target.rule)) {
      const key = JSON.stringify(feed)
      const entry = feeds.get(key) ?? { feed, targets: [] }
      entry.targets.push(target)
      feeds.set(key, entry)
    }
  }
  return feeds
}

export class FeishuTriggerChecker {
  private checking = false
  private readonly stopSignal = new AbortController()
  private readonly backoffs = new Map<string, Backoff>()
  private readonly fired = new Set<string>()

  constructor(private readonly deps: FeishuTriggerCheckerDeps) {}

  tick(): Promise<void> {
    if (this.checking || this.stopSignal.signal.aborted) {
      return Promise.resolve()
    }
    this.checking = true
    return this.check()
      .catch(() => {
        if (!this.stopSignal.signal.aborted) {
          console.warn('[feishu] Could not check automation triggers.')
        }
      })
      .finally(() => {
        this.checking = false
      })
  }

  stop(): void {
    this.stopSignal.abort()
  }

  private async check(): Promise<void> {
    const targets = feishuTargets(this.deps.automations(), this.deps.bots())
    const profiles = Map.groupBy(targets, (target) => JSON.stringify(target.profile ?? null))
    const state = await this.deps.readState()
    const before = JSON.stringify(state)
    const now = this.deps.now()
    for (const key of Object.keys(state.profiles)) {
      if (!profiles.has(key)) {
        delete state.profiles[key]
        this.backoffs.delete(key)
      }
    }
    for (const [key, entries] of profiles) {
      this.stopSignal.signal.throwIfAborted()
      const profile = (state.profiles[key] ??= { listeners: {}, feeds: {} })
      const feeds = feedsFor(entries)
      profile.listeners = Object.fromEntries(
        entries.map((target) => {
          const listener = listenerKey(target)
          return [listener, profile.listeners[listener] ?? now]
        })
      )
      profile.feeds = Object.fromEntries(
        [...feeds.keys()].map((feed) => [feed, profile.feeds[feed] ?? { cursor: now, readAt: now }])
      )
      const backoff = this.backoffs.get(key)
      if (backoff && now < backoff.until) {
        continue
      }
      try {
        const api = this.deps.api(entries[0].profile, this.stopSignal.signal)
        await this.checkProfile(profile, api, feeds, now)
        this.backoffs.delete(key)
      } catch (error) {
        this.stopSignal.signal.throwIfAborted()
        const failures = (backoff?.failures ?? 0) + 1
        const base = error instanceof FeishuReadError && error.rateLimited ? 60_000 : 5 * 60_000
        this.backoffs.set(key, {
          failures,
          until: this.deps.now() + Math.min(base * 2 ** (failures - 1), 30 * 60_000)
        })
        if (failures === 1) {
          console.warn(
            '[feishu] Backing off a trigger check.',
            error instanceof FeishuReadError ? error.message : ''
          )
        }
      }
    }
    if (JSON.stringify(state) !== before) {
      await this.deps.writeState(state)
    }
  }

  private async checkProfile(
    profile: FeishuProfileState,
    api: FeishuApi,
    feeds: Map<string, FeedTargets>,
    now: number
  ): Promise<void> {
    const account = await api.account()
    const identity = identityOf(account)
    if (profile.identity !== identity) {
      profile.identity = identity
      profile.listeners = Object.fromEntries(
        Object.keys(profile.listeners).map((key) => [key, now])
      )
      profile.feeds = Object.fromEntries(
        [...feeds.keys()].map((key) => [key, { cursor: now, readAt: now }])
      )
      return
    }
    const due = [...feeds]
      .filter(([key]) => profile.feeds[key].cursor < now)
      .sort(([left], [right]) => profile.feeds[left].readAt - profile.feeds[right].readAt)
      .slice(0, PAGES_PER_PROFILE)
    const pages: CheckedPage[] = []
    let readFailure: FeishuReadError | undefined
    for (const [key, feed] of due) {
      const state = profile.feeds[key]
      const floor = now - MAX_CATCH_UP_MS - OVERLAP_MS
      const window =
        state.pending && state.pending.until >= floor
          ? state.pending
          : { from: Math.max(floor, state.cursor - OVERLAP_MS), until: now }
      try {
        const page = await api.page(feed.feed, window)
        pages.push({ feed, state, window, page })
      } catch (error) {
        if (!(error instanceof FeishuReadError)) {
          throw error
        }
        state.readAt = now
        if (error.rateLimited) {
          readFailure = error
          break
        }
        // An expired page token can be retried from the last committed cursor.
        delete state.pending
        readFailure ??= error
      }
    }
    if (pages.length && identityOf(await api.account()) !== identity) {
      throw new FeishuReadError('The lark-cli user profile changed during a check.')
    }
    let handoffFailed = false
    for (const { feed, state, window, page } of pages) {
      let allHandedOff = true
      const from = Math.max(window.from, now - MAX_CATCH_UP_MS - OVERLAP_MS)
      for (const message of page.messages.sort(
        (left, right) => left.create_time - right.create_time
      )) {
        if (message.create_time < from || message.create_time >= window.until) {
          continue
        }
        const text = feishuMessageText(message)
        for (const target of feed.targets) {
          if (
            message.create_time >= profile.listeners[listenerKey(target)] &&
            matchesFeishuMessage(target.rule, message, account, text)
          ) {
            allHandedOff =
              (await this.fire(target, feishuRunEvent(target, message, account, text))) &&
              allHandedOff
          }
        }
      }
      state.readAt = now
      if (!allHandedOff) {
        handoffFailed = true
      } else if (page.next) {
        state.pending = { ...window, pageToken: page.next }
      } else {
        state.cursor = window.until
        delete state.pending
      }
    }
    if (readFailure) {
      throw readFailure
    }
    if (handoffFailed) {
      throw new FeishuReadError('Could not hand off a Feishu automation event.')
    }
  }

  private async fire(target: FeishuTarget, event: AutomationRunEvent): Promise<boolean> {
    this.stopSignal.signal.throwIfAborted()
    const key = JSON.stringify([target.automationId, event.key])
    if (this.fired.has(key)) {
      return true
    }
    const stillListening = feishuTargets(this.deps.automations(), this.deps.bots()).some(
      (current) =>
        listenerKey(current) === listenerKey(target) && current.profile === target.profile
    )
    if (!stillListening) {
      return true
    }
    try {
      await this.deps.runForEvent(target.automationId, event)
    } catch {
      return false
    }
    this.fired.add(key)
    if (this.fired.size > MAX_REMEMBERED_FIRES) {
      const oldest = this.fired.values().next().value
      if (oldest !== undefined) {
        this.fired.delete(oldest)
      }
    }
    return true
  }
}
