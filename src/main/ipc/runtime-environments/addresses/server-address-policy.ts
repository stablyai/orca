import { delayUnlessAborted } from '../../../../shared/concurrency/abort-aware-delay'

export type ServerLink = 'off' | 'connecting' | 'down' | 'up'
type Trigger = 'link' | 'choice' | 'network'

export type ServerAddressPolicyHost<Answer> = {
  /** Reaches the server at exactly this address, authenticated; null when it can't. */
  probe: (addressId: string, signal: AbortSignal) => Promise<Answer | null>
  /** Whether the server is still heard on the connection in use, not on a new one. */
  linkAnswers: (signal: AbortSignal) => Promise<boolean>
  /**
   * Dials this address from now on. False, changing nothing, while live requests would be lost;
   * `lost` says the link they wait on is dead, so there are none to protect.
   */
  moveTo: (addressId: string, answer: Answer | null, lost: boolean) => boolean
}

/** A first dial gets this long before the other addresses are tried beside it. */
export const CONNECTING_HEAD_START_MS = 2_000
/** How long an answering address waits for a better one that is still being tried. */
export const BETTER_ADDRESS_GRACE_MS = 1_000
export const BETTER_ADDRESS_CHECK_MS = 60_000
export const BETTER_ADDRESS_CONFIRM_MS = 5_000
/** After a network change, a link and address both silent this long are taken for dead. */
export const LINK_CHECK_MS = 3_000
/** Lets a move's own reconnect finish before a drop counts as another outage. */
export const MOVE_SETTLE_MS = 5_000
const DOWN_RETRY_MS = [3_000, 6_000, 12_000, 30_000, 60_000]
const IDLE_POLL_MS = 250
/** Orca's own background requests, such as a pull request lookup, can take many seconds. */
const MAX_IDLE_WAIT_MS = 30_000

/**
 * Which of a server's addresses to dial. Automatic follows the user's order: an outage moves to the
 * best address that answers, and a better one that answers twice takes over between requests. A
 * pinned address is the only one used, reachable or not. With one address there is nothing to do.
 */
export class ServerAddressPolicy<Answer> {
  private link: ServerLink = 'off'
  private lastMoveAt = -Infinity
  private running: AbortController | null = null

  constructor(
    private order: readonly string[],
    private pinnedId: string | null,
    private readonly host: ServerAddressPolicyHost<Answer>,
    /** The address in use, which a connected server keeps until a better one is proven. */
    public activeId = pinnedId ?? order[0]
  ) {}

  configure(order: readonly string[], pinnedId: string | null): void {
    this.order = order
    this.pinnedId = pinnedId
    this.restart('choice')
  }

  linkChanged(link: ServerLink): void {
    // Each retry of a server that is down starts by connecting; that is the same outage.
    if (link === this.link || (link === 'connecting' && this.link === 'down')) {
      return
    }
    this.link = link
    this.restart('link')
  }

  /** The network came back or changed: skip the waits, and doubt the link in use. */
  networkChanged(): void {
    this.restart('network')
  }

  stop(): void {
    this.running?.abort()
    this.running = null
  }

  private restart(trigger: Trigger): void {
    this.stop()
    const running = new AbortController()
    this.running = running
    this.run(running.signal, trigger).catch((error: unknown) => {
      if (!running.signal.aborted) {
        console.warn('[runtime-environments] choosing a server address failed:', error)
      }
    })
  }

  private async run(signal: AbortSignal, trigger: Trigger): Promise<void> {
    const only = this.pinnedId ?? (this.order.length === 1 ? this.order[0] : null)
    const wanted = only ?? (this.order.includes(this.activeId) ? null : this.order[0])
    if (wanted !== null && wanted !== this.activeId) {
      await this.moveWhenIdle(wanted, null, signal, Infinity)
      if (only !== null && (this.link === 'connecting' || this.link === 'down')) {
        // The answer replaces a check that is still waiting on the address just left.
        const answer = await this.host.probe(only, signal)
        signal.throwIfAborted()
        if (answer) {
          this.move(only, answer)
        }
      }
    }
    if (only !== null || this.link === 'off') {
      return
    }
    await (this.link === 'up' ? this.climb(signal, trigger) : this.recover(signal, trigger))
  }

  private async recover(signal: AbortSignal, trigger: Trigger): Promise<void> {
    if (trigger === 'link') {
      const settled = this.lastMoveAt + MOVE_SETTLE_MS - Date.now()
      await wait(
        Math.max(settled, this.link === 'connecting' ? CONNECTING_HEAD_START_MS : 0),
        signal
      )
    }
    for (let round = 0; ; round += 1) {
      const best = await this.bestAnswering(this.order, signal)
      if (best) {
        this.move(best.id, best.answer)
      }
      await wait(DOWN_RETRY_MS[Math.min(round, DOWN_RETRY_MS.length - 1)], signal)
    }
  }

  private async climb(signal: AbortSignal, trigger: Trigger): Promise<void> {
    if (trigger === 'network') {
      await this.leaveDeadLink(signal)
    }
    for (let first = trigger !== 'link'; this.activeId !== this.order[0]; first = false) {
      if (!first) {
        await wait(BETTER_ADDRESS_CHECK_MS, signal)
      }
      const better = this.order.slice(0, this.order.indexOf(this.activeId))
      const best = await this.bestAnswering(better, signal)
      if (!best) {
        continue
      }
      await wait(BETTER_ADDRESS_CONFIRM_MS, signal)
      const answer = await this.host.probe(best.id, signal)
      signal.throwIfAborted()
      if (answer) {
        await this.moveWhenIdle(best.id, answer, signal, MAX_IDLE_WAIT_MS)
      }
    }
  }

  /** A socket cut off by a network change looks open until its keepalive runs out, about 30 s. */
  private async leaveDeadLink(signal: AbortSignal): Promise<void> {
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), LINK_CHECK_MS)
    const asking = AbortSignal.any([signal, limit.signal])
    // A slow address can take longer to sign in to than a live link takes to answer.
    const alive = await anyTrue([
      this.host.linkAnswers(asking),
      this.host.probe(this.activeId, asking).then((answer) => answer !== null)
    ])
    clearTimeout(timer)
    limit.abort()
    signal.throwIfAborted()
    const best = alive ? null : await this.bestAnswering(this.order, signal)
    if (best && best.id !== this.activeId) {
      this.move(best.id, best.answer, true)
    }
  }

  private async moveWhenIdle(
    id: string,
    answer: Answer | null,
    signal: AbortSignal,
    maxWaitMs: number
  ): Promise<void> {
    signal.throwIfAborted()
    const giveUpAt = Date.now() + maxWaitMs
    while (!this.move(id, answer) && Date.now() < giveUpAt) {
      await wait(IDLE_POLL_MS, signal)
    }
  }

  private move(id: string, answer: Answer | null, lost = false): boolean {
    const previous = { activeId: this.activeId, lastMoveAt: this.lastMoveAt }
    // Set first: the move itself reports the link dropping.
    this.activeId = id
    this.lastMoveAt = Date.now()
    if (this.host.moveTo(id, answer, lost)) {
      return true
    }
    Object.assign(this, previous)
    return false
  }

  /** The earliest listed address that answers, without waiting out the dead ones before it. */
  private async bestAnswering(
    ids: readonly string[],
    signal: AbortSignal
  ): Promise<{ id: string; answer: Answer } | null> {
    const round = new AbortController()
    const probing = AbortSignal.any([signal, round.signal])
    const answers = new Map<string, Answer | null>()
    const best = await new Promise<{ id: string; answer: Answer } | null>((resolve) => {
      let grace: ReturnType<typeof setTimeout> | undefined
      const settle = (): void => {
        clearTimeout(grace)
        for (const id of ids) {
          const answer = answers.get(id)
          if (answer) {
            resolve({ id, answer })
            return
          }
        }
        resolve(null)
      }
      for (const id of ids) {
        void this.host.probe(id, probing).then((answer) => {
          answers.set(id, answer)
          const front = ids.find((candidate) => answers.get(candidate) !== null)
          if (front === undefined || answers.has(front)) {
            settle()
          } else if (answer) {
            grace ??= setTimeout(settle, BETTER_ADDRESS_GRACE_MS)
          }
        })
      }
    })
    round.abort()
    signal.throwIfAborted()
    return best
  }
}

function anyTrue(checks: readonly Promise<boolean>[]): Promise<boolean> {
  const passed = checks.map(async (check) => {
    if (!(await check)) {
      throw new Error('No answer')
    }
  })
  return Promise.any(passed).then(
    () => true,
    () => false
  )
}

async function wait(ms: number, signal: AbortSignal): Promise<void> {
  await delayUnlessAborted(ms, signal)
  signal.throwIfAborted()
}
