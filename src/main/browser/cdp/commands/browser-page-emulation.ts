import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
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
      return { set: true }
    } finally {
      if (!this.hasTimezone && !this.media) {
        this.close()
      }
    }
  }
}
