import {
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
  BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY
} from '#shared/browser/runtime/browser-runtime-capabilities'
import type { OrcadBrowserProbeResult, OrcadBrowserProvider } from './orcad-browser-provider'

const KNOWN_ELECTRON_ENGINE_CAPABILITIES: readonly string[] = [
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY
]

type KnownAvailability =
  | { available: true; kind: 'electron' | 'chromium' }
  | { available: false; kind: null }

function normalizeDefaultProfileId(profileId: string | null | undefined): string | null {
  return typeof profileId === 'string' && profileId.length > 0 && profileId !== 'default'
    ? profileId
    : null
}

/**
 * Tracks dormant availability, engine capabilities, identity support, and configured default
 * profile across on-demand idle shutdowns while fencing stale startup probes by epoch.
 */
export class OrcadBrowserDormantState {
  private availabilityEpoch = 0
  private knownAvailability: KnownAvailability = { available: false, kind: null }
  private lastKnownCapabilities: Map<string, boolean> | null = null
  private lastKnownIdentitySupported: boolean | null = null
  private defaultProfileKnown = false
  private lastKnownDefaultProfileId: string | null = null

  beginProbeEpoch(): number {
    this.availabilityEpoch += 1
    return this.availabilityEpoch
  }

  recordProbeResult(epoch: number, result: OrcadBrowserProbeResult): boolean {
    if (this.availabilityEpoch !== epoch) {
      return false
    }
    this.knownAvailability = result.available
      ? { available: true, kind: result.kind }
      : { available: false, kind: null }
    return true
  }

  recordProbeFailure(epoch: number): boolean {
    if (this.availabilityEpoch !== epoch) {
      return false
    }
    this.knownAvailability = { available: false, kind: null }
    return true
  }

  recordAttachedProvider(provider: OrcadBrowserProvider): void {
    // Advance epoch so any older in-flight startup probe cannot overwrite a successful attach.
    this.availabilityEpoch += 1
    this.knownAvailability = { available: true, kind: provider.kind }
    const capabilities = new Map<string, boolean>()
    for (const capability of KNOWN_ELECTRON_ENGINE_CAPABILITIES) {
      capabilities.set(capability, provider.supportsEngineCapability?.(capability) === true)
    }
    this.lastKnownCapabilities = capabilities
    this.lastKnownIdentitySupported = provider.identity ? provider.identity() !== null : false
    if (!provider.getEngineDefaultProfileId) {
      this.recordDefaultProfileId(null)
    }
  }

  isAvailableWhileDormant(): boolean {
    return this.knownAvailability.available
  }

  recordLiveCapability(capability: string, supported: boolean): void {
    this.lastKnownCapabilities ??= new Map()
    this.lastKnownCapabilities.set(capability, supported)
  }

  supportsDormantCapability(capability: string): boolean {
    if (this.lastKnownCapabilities?.has(capability)) {
      return this.lastKnownCapabilities.get(capability) === true
    }
    if (this.knownAvailability.available && this.knownAvailability.kind === 'electron') {
      return KNOWN_ELECTRON_ENGINE_CAPABILITIES.includes(capability)
    }
    return false
  }

  recordIdentitySupported(supported: boolean): void {
    this.lastKnownIdentitySupported = supported
  }

  canServeLazyIdentity(): boolean {
    return (
      this.knownAvailability.available &&
      this.knownAvailability.kind === 'electron' &&
      this.lastKnownIdentitySupported !== false
    )
  }

  isConfirmedDefaultProfile(): boolean {
    if (this.defaultProfileKnown) {
      return this.lastKnownDefaultProfileId === null
    }
    return this.knownAvailability.available && this.knownAvailability.kind === 'chromium'
  }

  getKnownDefaultProfileId(): string | null {
    return this.defaultProfileKnown ? this.lastKnownDefaultProfileId : null
  }

  recordDefaultProfileId(profileId: string | null | undefined): void {
    this.defaultProfileKnown = true
    this.lastKnownDefaultProfileId = normalizeDefaultProfileId(profileId)
  }

  clearKnownDefaultProfile(): void {
    this.defaultProfileKnown = false
    this.lastKnownDefaultProfileId = null
  }
}
