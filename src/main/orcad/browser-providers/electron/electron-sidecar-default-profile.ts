import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BrowserError } from '../../../browser/browser-error'

type SidecarRequest = (m: RuntimeMetadata, method: string, params: unknown) => Promise<unknown>
const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const readDefaultId = (r: unknown): string | null => {
  const v = isObj(r) ? r.defaultProfileId : null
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
  async trackRpc<T>(method: string, run: () => Promise<T>): Promise<T> {
    if (method === 'browserProfileSetDefault') {
      this.setDefaultSeq += 1
    }
    const { epoch, generation, setDefaultSeq } = this
    const mutating = method === 'browserProfileSetDefault' || method === 'browserProfileDelete'
    try {
      const res = await run()
      if (generation !== this.generation) {
        return res
      }
      if (method === 'browserProfileSetDefault') {
        const fresh = setDefaultSeq === this.setDefaultSeq && epoch === this.epoch
        this.epoch += 1
        this.value = fresh ? readDefaultId(res) : undefined
      } else if (method === 'browserProfileList' && this.epoch === epoch) {
        this.value = readDefaultId(res)
      } else if (method === 'browserProfileDelete' && isObj(res) && res.deleted === true) {
        this.epoch += 1
        this.value =
          typeof res.profileId === 'string' && res.profileId === this.value ? null : this.value
      }
      return res
    } catch (error) {
      if (generation === this.generation && mutating) {
        this.epoch += 1
        this.value = undefined
      }
      throw error
    }
  }
  async prepareCreate(
    original: Record<string, unknown>,
    params: Record<string, unknown>,
    resolveDefault: () => Promise<string | null>
  ): Promise<Record<string, unknown>> {
    if (typeof original.profileId === 'string' && original.profileId.length > 0) {
      return original
    }
    const profileId = (await resolveDefault()) ?? undefined
    params.profileId = profileId ?? 'default'
    return profileId ? { ...original, profileId } : original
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
      const { epoch, generation } = this
      const clear = () => {
        this.pendingLookup = this.pendingLookup === lookup ? null : this.pendingLookup
      }
      const lookup = request(metadata, 'browser.profileList', {})
        .then((res) => {
          if (this.generation !== generation) {
            return null
          }
          if (this.epoch === epoch || this.value !== undefined) {
            return this.epoch === epoch ? (this.value = readDefaultId(res)) : this.value!
          }
          clear()
          if (retried) {
            throw new BrowserError('browser_unavailable', 'Default profile changed during lookup')
          }
          return this.resolve(metadata, isAvailable, request, true)
        })
        .catch((error: unknown) => {
          const code = error instanceof BrowserError ? error.code : undefined
          const ok = code === 'method_not_found' || code === 'browser_profile_unavailable'
          if (this.generation === generation && !ok) {
            throw error
          }
          if (ok && this.generation === generation && this.epoch === epoch) {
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
