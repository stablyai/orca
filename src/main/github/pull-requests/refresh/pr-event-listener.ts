import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { sleep } from '../../../git/command-runner/hosted-cli/gh-retry-policy'
import type { ghRepoExecOptions } from '../../repositories/github-repository-identity'

const EVENT_TYPES = [
  'state.changed',
  'head.changed',
  'check_suite.status.changed',
  'review.submitted',
  'merge_conflict'
]
  .map((name) => `com.github.pull_request.${name}.v1`)
  .join(',')

// Selecting through PRs should not create a subscription for each.
const DWELL_MS = 60_000
// gh misses events until its stream attaches, so only reads made after this count as covered.
const ATTACH_MS = 5_000
// Bounds how long a listener can outlive a crashed Orca.
const LISTEN_MS = 10 * 60_000
// Older gh, no preview access, or no free subscription: keep polling and ask again later.
const UNAVAILABLE_PAUSE_MS = 30 * 60_000
const TIMED_OUT_EXIT_CODE = 8

type PREventTarget = {
  key: string
  url: string
  options: ReturnType<typeof ghRepoExecOptions>
}

type Listening = PREventTarget & { controller: AbortController; coveredFrom: number }

function timedOut(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === TIMED_OUT_EXIT_CODE
  )
}

/** Listens for GitHub's events on one PR at a time, so its timed reads can be rarer. */
class PREventListener {
  private listening: Listening | null = null
  private pausedUntil = 0

  constructor(
    private readonly hooks: { changed: (key: string) => void; ended: (key: string) => void }
  ) {}

  get key(): string | null {
    return this.listening?.key ?? null
  }

  /** Whether an event would have announced any change since a read at `fetchedAt`. */
  covers(key: string, fetchedAt: number | null | undefined): boolean {
    return this.listening?.key === key && (fetchedAt ?? 0) >= this.listening.coveredFrom
  }

  follow(target: PREventTarget): void {
    if (this.listening?.url === target.url && this.listening.key === target.key) {
      return
    }
    this.stop()
    if (Date.now() < this.pausedUntil) {
      return
    }
    this.listening = {
      ...target,
      controller: new AbortController(),
      coveredFrom: Number.POSITIVE_INFINITY
    }
    void this.run(this.listening)
  }

  stop(): void {
    this.listening?.controller.abort()
    this.listening = null
  }

  private async run(current: Listening): Promise<void> {
    const { signal } = current.controller
    let ownedSubscription: string | null = null
    let attachedAt = 0
    try {
      await sleep(DWELL_MS, signal)
      // gh returns an existing subscription when one matches; deleting it would end its other listeners.
      const listArgs = ['subscription', 'list', '--limit', '100', '--json', 'id', '--jq', '.[].id']
      const existing = await this.gh(current, listArgs, signal)
      const createArgs = ['subscription', 'create', '--resource', current.url]
      const subscription = await this.gh(current, [...createArgs, '--event', EVENT_TYPES], signal)
      attachedAt = Date.now()
      if (!existing.split(/\r?\n/).includes(subscription)) {
        ownedSubscription = subscription
      }
      current.coveredFrom = attachedAt + ATTACH_MS
      for (;;) {
        const hadEvent = await this.nextEvent(current, subscription, signal)
        // Each replacement stream misses events while attaching, whether the previous one saw an event or timed out.
        current.coveredFrom = Date.now() + ATTACH_MS
        if (hadEvent) {
          // The read waits for the next stream, so a change between the two streams is not missed.
          void sleep(ATTACH_MS, signal).then(
            () => this.hooks.changed(current.key),
            () => {}
          )
        }
      }
    } catch {
      // A stream that worked and then ended, such as an expired subscription, may start again.
      const neverWorked = attachedAt === 0 || Date.now() - attachedAt < DWELL_MS
      if (!signal.aborted && neverWorked) {
        this.pausedUntil = Date.now() + UNAVAILABLE_PAUSE_MS
      }
    } finally {
      if (this.listening === current) {
        this.stop()
        this.hooks.ended(current.key)
      }
      if (ownedSubscription) {
        // An account can hold 100 for 24 hours, shared with the user's agents.
        await this.gh(current, ['subscription', 'delete', ownedSubscription]).catch(() => {})
      }
    }
  }

  private async nextEvent(
    current: Listening,
    subscription: string,
    signal: AbortSignal
  ): Promise<boolean> {
    try {
      const args = ['listen', '--subscription', subscription, '--timeout', `${LISTEN_MS / 1000}s`]
      await this.gh(current, args, signal, LISTEN_MS + 60_000)
      return true
    } catch (error) {
      if (timedOut(error)) {
        return false
      }
      throw error
    }
  }

  private async gh(
    { options }: Listening,
    args: string[],
    signal?: AbortSignal,
    timeout = 30_000
  ): Promise<string> {
    const { stdout } = await ghExecFileAsync(['event', ...args], {
      ...options,
      host: 'github.com',
      encoding: 'utf-8',
      idempotent: false,
      timeout,
      signal
    })
    return stdout.trim()
  }
}

type PREventHooks = ConstructorParameters<typeof PREventListener>[0]
let hooks: PREventHooks = { changed: () => {}, ended: () => {} }

export function setPREventHooks(next: PREventHooks): void {
  hooks = next
}

export const prEventListener = new PREventListener({
  changed: (key) => hooks.changed(key),
  ended: (key) => hooks.ended(key)
})
