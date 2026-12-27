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

type Change = {
  value: BrowserPageEmulation
  state: 'pending' | 'active' | 'cleared' | 'failed'
  previous?: Change
  restoreSite?: () => Promise<void>
}

// Chromium applies commands in order on a session. A slow receipt can arrive after a retry.
export class PageEmulation {
  private readonly latest = new Map<BrowserPageEmulation['kind'], Change>()

  constructor(
    private readonly send: CdpCommandSender,
    readonly close: () => void
  ) {}

  get hasTimeZone(): boolean {
    return this.latest.has('timezone')
  }

  mediaForSite(restoreSite: () => Promise<void>): Media | undefined {
    const change = this.latest.get('media')
    if (change?.state === 'pending') {
      change.restoreSite = restoreSite
    }
    return change?.value.kind === 'media' ? change.value : undefined
  }

  async set(override: BrowserPageEmulation): Promise<{ set: true }> {
    const { kind } = override
    const change: Change = { value: override, state: 'pending', previous: this.latest.get(kind) }
    this.latest.set(kind, change)
    try {
      if (override.kind === 'timezone') {
        await this.send('Emulation.setTimezoneOverride', { timezoneId: override.timezone ?? '' })
        change.state = override.timezone === null ? 'cleared' : 'active'
      } else {
        const features = mediaFeatures(override)
        await this.send('Emulation.setEmulatedMedia', { features })
        change.state = features.length ? 'active' : 'cleared'
      }
      change.previous = undefined
      change.restoreSite = undefined
      return { set: true }
    } catch (error) {
      if (error instanceof BrowserError && error.code === 'browser_timeout') {
        // Keep the session until a later command confirms or resets this setting.
        change.previous = undefined
        throw new BrowserError(
          error.code,
          `The page may have applied the ${kind} change. Set or reset it again to confirm.`
        )
      }
      change.state = 'failed'
      throw error
    } finally {
      if (this.latest.get(kind) === change) {
        await this.settle(change)
      }
    }
  }

  private async settle(change: Change): Promise<void> {
    let current: Change | undefined = change
    let restore: Change['restoreSite']
    while (current?.state === 'failed') {
      restore ??= current.restoreSite
      current = current.previous
    }
    if (current && current.state !== 'cleared') {
      this.latest.set(change.value.kind, current)
    } else {
      this.latest.delete(change.value.kind)
      if (!this.latest.size) {
        this.close()
      }
    }
    await restore?.().catch(() => {}) // Preserve the original command failure.
  }
}
