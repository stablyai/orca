import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'

type SidecarRequest = (m: RuntimeMetadata, method: string, params: unknown) => Promise<unknown>
type CacheToken = { epoch: number; generation: number }

const readSidecarDefaultProfileId = (result: unknown): string | null => {
  const value =
    result && typeof result === 'object' && !Array.isArray(result) && 'defaultProfileId' in result
      ? result.defaultProfileId
      : null
  return typeof value === 'string' && value.length > 0 && value !== 'default' ? value : null
}

/** Caches the Electron sidecar's configured default profile across tab creates and profile RPCs. */
export class ElectronSidecarDefaultProfileCache {
  private value: string | null | undefined = undefined
  private epoch = 0
  private generation = 0
  private pendingLookup: Promise<string | null> | null = null

  reset(): void {
    this.generation += 1
    this.epoch += 1
    this.value = undefined
    this.pendingLookup = null
  }

  captureEpoch = (): CacheToken => ({ epoch: this.epoch, generation: this.generation })

  profileIdForCreate = (original: Record<string, unknown>): string | undefined =>
    typeof original.profileId === 'string' ? original.profileId : (this.value ?? undefined)

  recordRpcResult(method: string, result: unknown, captured: CacheToken): void {
    if (captured.generation !== this.generation) {
      return
    }
    if (method === 'browserProfileSetDefault') {
      this.epoch += 1
      this.value = readSidecarDefaultProfileId(result)
    } else if (method === 'browserProfileList' && this.epoch === captured.epoch) {
      this.value = readSidecarDefaultProfileId(result)
    } else if (
      method === 'browserProfileDelete' &&
      typeof result === 'object' &&
      result !== null &&
      'deleted' in result &&
      result.deleted === true
    ) {
      this.epoch += 1
      if ('profileId' in result && result.profileId === this.value) {
        this.value = null
      }
    }
  }

  resolve(
    metadata: RuntimeMetadata | null,
    isAvailable: boolean,
    request: SidecarRequest,
    retried = false
  ): Promise<string | null> {
    if (this.value !== undefined || !metadata || !isAvailable) {
      return Promise.resolve(this.value ?? null)
    }
    if (!this.pendingLookup) {
      const { epoch, generation } = this.captureEpoch()
      const lookup = request(metadata, 'browser.profileList', {})
        .then((res) => {
          if (this.generation !== generation) {
            return null
          }
          if (this.epoch === epoch) {
            return (this.value = readSidecarDefaultProfileId(res))
          }
          if (this.value !== undefined) {
            return this.value
          }
          if (this.pendingLookup === lookup) {
            this.pendingLookup = null
          }
          return retried ? null : this.resolve(metadata, isAvailable, request, true)
        })
        .catch(() => null)
        .finally(() => {
          if (this.pendingLookup === lookup) {
            this.pendingLookup = null
          }
        })
      this.pendingLookup = lookup
    }
    return this.pendingLookup
  }
}
