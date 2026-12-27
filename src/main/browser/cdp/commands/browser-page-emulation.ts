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

// Both overrides outlive navigation, but Chromium clears them when their CDP session detaches.
export class PageEmulation {
  private hasTimezone = false
  private readonly unconfirmed = new Set<BrowserPageEmulation['kind']>()
  media?: Media

  constructor(
    private readonly send: CdpCommandSender,
    readonly close: () => void
  ) {}

  async set(override: BrowserPageEmulation): Promise<{ set: true }> {
    try {
      if (override.kind === 'timezone') {
        await this.send('Emulation.setTimezoneOverride', { timezoneId: override.timezone ?? '' })
        this.hasTimezone = override.timezone !== null
      } else {
        const features = mediaFeatures(override)
        await this.send('Emulation.setEmulatedMedia', { features })
        this.media = features.length ? override : undefined
      }
      this.unconfirmed.delete(override.kind)
      return { set: true }
    } catch (error) {
      if (error instanceof BrowserError && error.code === 'browser_timeout') {
        // A timed-out CDP write may still apply. Resetting the other setting must not detach it.
        this.unconfirmed.add(override.kind)
        throw new BrowserError(
          error.code,
          `The page may have applied the ${override.kind} change. Set or reset it again to confirm.`
        )
      }
      throw error
    } finally {
      if (!this.hasTimezone && !this.media && this.unconfirmed.size === 0) {
        this.close()
      }
    }
  }
}
