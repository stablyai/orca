import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BrowserError } from '../../../browser/browser-error'
type SidecarRequest = (m: RuntimeMetadata, method: string, params: unknown) => Promise<unknown>
type CacheToken = { epoch: number; generation: number; setDefaultSeq: number }
const readSidecarDefaultProfileId = (result: unknown): string | null => {
  const v =
    result && typeof result === 'object' && !Array.isArray(result) && 'defaultProfileId' in result
      ? result.defaultProfileId
      : null
  return typeof v === 'string' && v.length > 0 && v !== 'default' ? v : null
}
export class ElectronSidecarDefaultProfileCache {
  private value: string | null | undefined = undefined
  private epoch = 0
  private generation = 0
  private setDefaultSeq = 0
  private pendingLookup: Promise<string | null> | null = null
  reset(): void {
    this.generation += 1
    this.epoch += 1
    this.value = undefined
    this.pendingLookup = null
  }
  captureEpoch(method?: string): CacheToken {
    if (method === 'browserProfileSetDefault') {
      this.setDefaultSeq += 1
    }
    return { epoch: this.epoch, generation: this.generation, setDefaultSeq: this.setDefaultSeq }
  }
  recordRpcResult(method: string, result: unknown, captured: CacheToken): void {
    if (captured.generation !== this.generation) {
      return
    }
    if (method === 'browserProfileSetDefault') {
      const fresh = captured.setDefaultSeq === this.setDefaultSeq && captured.epoch === this.epoch
      this.epoch += 1
      this.value = fresh ? readSidecarDefaultProfileId(result) : undefined
    } else if (method === 'browserProfileList' && this.epoch === captured.epoch) {
      this.value = readSidecarDefaultProfileId(result)
    } else if (method === 'browserProfileDelete' && result && typeof result === 'object') {
      if ('deleted' in result && result.deleted === true) {
        this.epoch += 1
        if ('profileId' in result && result.profileId === this.value) {
          this.value = null
        }
      }
    }
  }
  recordRpcError(method: string, captured: CacheToken): void {
    const mutating = method === 'browserProfileSetDefault' || method === 'browserProfileDelete'
    if (captured.generation === this.generation && mutating) {
      this.epoch += 1
      this.value = undefined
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
      const clear = () => {
        if (this.pendingLookup === lookup) {
          this.pendingLookup = null
        }
      }
      const lookup = request(metadata, 'browser.profileList', {})
        .then((res) => {
          if (this.generation !== generation || this.epoch === epoch || this.value !== undefined) {
            return this.generation !== generation
              ? null
              : this.epoch === epoch
                ? (this.value = readSidecarDefaultProfileId(res))
                : (this.value ?? null)
          }
          clear()
          if (retried) {
            throw new BrowserError('browser_unavailable', 'Default profile changed during lookup')
          }
          return this.resolve(metadata, isAvailable, request, true)
        })
        .catch((error: unknown) => {
          const c = error instanceof BrowserError ? error.code : undefined
          const unsupported = c === 'method_not_found' || c === 'browser_profile_unavailable'
          if (this.generation === generation && !unsupported) {
            throw error
          }
          if (unsupported && this.generation === generation && this.epoch === epoch) {
            this.value = null
          }
          return null
        })
        .finally(clear)
      this.pendingLookup = lookup
    }
    return this.pendingLookup
  }
}
