import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import type { CdpCommandSender } from '../debugger/cdp-command-sender'

type Media = Extract<BrowserPageEmulation, { kind: 'media' }>

export function mediaFeatures(media: Media, scheme?: string) {
  return [
    { name: 'prefers-color-scheme', value: scheme ?? media.colorScheme ?? '' },
    { name: 'prefers-reduced-motion', value: media.reducedMotion ?? 'no-preference' },
    { name: 'forced-colors', value: media.forcedColors }
  ]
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
        const next = override.forcedColors === 'reset' ? undefined : override
        await this.send('Emulation.setEmulatedMedia', {
          features: next ? mediaFeatures(next) : []
        })
        this.media = next
      }
      return { set: true }
    } finally {
      if (!this.hasTimezone && !this.media) {
        this.close()
      }
    }
  }
}
