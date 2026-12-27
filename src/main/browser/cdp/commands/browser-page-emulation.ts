import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import { BrowserError } from '../../browser-error'
import type { CdpCommandSender } from '../debugger/cdp-command-sender'

type Media = Extract<BrowserPageEmulation, { kind: 'media' }>

export function mediaFeatures(media?: Media, scheme = media?.colorScheme) {
  const features: { name: string; value: string }[] = []
  if (scheme) {
    features.push({ name: 'prefers-color-scheme', value: scheme })
  }
  if (media?.reducedMotion) {
    features.push({ name: 'prefers-reduced-motion', value: media.reducedMotion })
  }
  if (media && media.forcedColors !== 'reset') {
    features.push({ name: 'forced-colors', value: media.forcedColors })
  }
  return features
}

type Kind = BrowserPageEmulation['kind']
type Change = {
  value: BrowserPageEmulation
  state: 'pending' | 'active' | 'cleared' | 'failed'
  previous?: Change
  needsRefresh?: boolean
  stopWatching?: () => void
}

function stopWatching(change?: Change): void {
  while (change) {
    change.stopWatching?.()
    change = change.previous
  }
}

// Chromium applies commands in order on a session. A slow receipt can arrive after a retry.
export class PageEmulation {
  private readonly latest = new Map<Kind, Change>()

  constructor(
    private readonly send: CdpCommandSender,
    private readonly release: () => void,
    private readonly refresh?: (kind: Kind) => Promise<void>
  ) {}

  readonly close = (): void => {
    for (const change of this.latest.values()) {
      stopWatching(change)
    }
    this.latest.clear()
    this.release()
  }

  get hasTimeZone(): boolean {
    return this.latest.has('timezone')
  }

  confirmed(kind: Kind): BrowserPageEmulation | undefined {
    let change = this.latest.get(kind)
    if (change?.state === 'pending') {
      // Send confirmed values now and reconcile again before acknowledging the write.
      change.needsRefresh = true
      while (change && (change.state === 'pending' || change.state === 'failed')) {
        change = change.previous
      }
    }
    return change?.state === 'active' ? change.value : undefined
  }

  async set(override: BrowserPageEmulation, revoked?: AbortSignal): Promise<{ set: true }> {
    const { kind } = override
    const change: Change = {
      value: override,
      state: 'pending',
      previous: this.latest.get(kind)
    }
    this.latest.set(kind, change)
    if (revoked) {
      this.watch(change, revoked)
    }
    try {
      if (override.kind === 'timezone') {
        await this.send('Emulation.setTimezoneOverride', { timezoneId: override.timezone ?? '' })
        change.state = override.timezone === null ? 'cleared' : 'active'
      } else {
        const features = mediaFeatures(override)
        await this.send('Emulation.setEmulatedMedia', { features })
        change.state = features.length ? 'active' : 'cleared'
      }
      revoked?.throwIfAborted()
      stopWatching(change.previous)
      change.previous = undefined
      return { set: true }
    } catch (error) {
      if (error instanceof BrowserError && error.code === 'browser_timeout') {
        // Keep the session until a later command confirms or resets this setting.
        stopWatching(change.previous)
        change.previous = undefined
        throw new BrowserError(
          error.code,
          `The page may have applied the ${kind} change. Set or reset it again to confirm.`
        )
      }
      change.state = 'failed'
      change.stopWatching?.()
      throw error
    } finally {
      if (this.latest.get(kind) === change) {
        const refresh = this.settle(change)
        // Preserve the original command failure.
        await (change.state === 'failed' ? refresh.catch(() => {}) : refresh)
      }
    }
  }

  private watch(change: Change, revoked: AbortSignal): void {
    const { kind } = change.value
    const revoke = (): void => {
      change.state = 'failed'
      const latest = this.latest.get(kind)
      if (latest) {
        latest.needsRefresh = true
        void this.settle(latest).catch(() => {
          console.warn('[browser] could not restore page settings after remote disconnect', kind)
        })
      }
    }
    revoked.addEventListener('abort', revoke, { once: true })
    change.stopWatching = () => revoked.removeEventListener('abort', revoke)
  }

  private async settle(change: Change): Promise<void> {
    const { kind } = change.value
    let current: Change | undefined = change
    let refresh = false
    while (current?.state === 'failed') {
      refresh ||= !!current.needsRefresh
      current.stopWatching?.()
      current = current.previous
    }
    if (current && current.state !== 'cleared') {
      this.latest.set(kind, current)
    } else {
      current?.stopWatching?.()
      this.latest.delete(kind)
      if (!this.latest.size) {
        this.close()
      }
    }
    if (refresh || current?.needsRefresh) {
      if (current) {
        current.needsRefresh = false
      }
      await this.refresh?.(kind)
    }
  }
}
