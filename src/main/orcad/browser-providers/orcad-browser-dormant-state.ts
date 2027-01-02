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
 * profile across on-demand idle shutdowns while fencing stale probes and profile reads by epoch.
 */
export class OrcadBrowserDormantState {
  private availabilityEpoch = 0
  private knownAvailability: KnownAvailability = { available: false, kind: null }
  private lastKnownCapabilities: Map<string, boolean> | null = null
  private lastKnownIdentitySupported: boolean | null = null
  private defaultProfileKnown = false
  private lastKnownDefaultProfileId: string | null = null
  private defaultProfileMutationEpoch = 0
  private defaultProfileSetSeq = 0
  private pendingDefaultProfileDeletes = 0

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
    if (!provider.getEngineDefaultProfileId) {
      this.defaultProfileKnown = true
      this.lastKnownDefaultProfileId = null
    }
    if (!provider.isAvailable()) {
      // Install-parked providers are not live yet; do not snapshot their temporary false/null answers.
      this.lastKnownCapabilities = null
      this.lastKnownIdentitySupported = null
      return
    }
    this.snapshotLiveProviderFeatures(provider)
  }

  refreshLiveProviderFeatures(provider: OrcadBrowserProvider): void {
    if (!provider.isAvailable()) {
      return
    }
    this.snapshotLiveProviderFeatures(provider)
  }

  private snapshotLiveProviderFeatures(provider: OrcadBrowserProvider): void {
    const capabilities = new Map<string, boolean>()
    for (const capability of KNOWN_ELECTRON_ENGINE_CAPABILITIES) {
      capabilities.set(capability, provider.supportsEngineCapability?.(capability) === true)
    }
    this.lastKnownCapabilities = capabilities
    this.lastKnownIdentitySupported = provider.identity ? provider.identity() !== null : false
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

  getDefaultProfileEpoch(): number {
    return this.defaultProfileMutationEpoch
  }

  recordDefaultProfileList(startedEpoch: number, profileId: string | null | undefined): void {
    if (
      this.pendingDefaultProfileDeletes > 0 ||
      this.defaultProfileMutationEpoch !== startedEpoch
    ) {
      return
    }
    this.defaultProfileKnown = true
    this.lastKnownDefaultProfileId = normalizeDefaultProfileId(profileId)
  }

  beginDefaultProfileSet(): number {
    this.defaultProfileMutationEpoch += 1
    this.defaultProfileSetSeq += 1
    return this.defaultProfileSetSeq
  }

  recordDefaultProfileSet(
    setSeq: number,
    profileId: string | null | undefined,
    hasDefaultProfileField: boolean
  ): void {
    this.defaultProfileMutationEpoch += 1
    if (
      this.pendingDefaultProfileDeletes === 0 &&
      setSeq === this.defaultProfileSetSeq &&
      hasDefaultProfileField
    ) {
      this.defaultProfileKnown = true
      this.lastKnownDefaultProfileId = normalizeDefaultProfileId(profileId)
      return
    }
    this.clearKnownDefaultProfile()
  }

  failDefaultProfileSet(): void {
    this.defaultProfileMutationEpoch += 1
    this.clearKnownDefaultProfile()
  }

  beginDefaultProfileDelete(): void {
    this.defaultProfileMutationEpoch += 1
    this.pendingDefaultProfileDeletes += 1
    this.clearKnownDefaultProfile()
  }

  endDefaultProfileDelete(deleted: boolean): void {
    this.pendingDefaultProfileDeletes = Math.max(0, this.pendingDefaultProfileDeletes - 1)
    if (deleted) {
      this.defaultProfileMutationEpoch += 1
      this.clearKnownDefaultProfile()
    }
  }

  private clearKnownDefaultProfile(): void {
    this.defaultProfileKnown = false
    this.lastKnownDefaultProfileId = null
  }
}
