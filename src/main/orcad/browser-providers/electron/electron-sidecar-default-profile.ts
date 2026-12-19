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
  private readonly deletes = new Set<Promise<void>>()
  private pendingLookup: Promise<string | null> | null = null
  private invalidate(): void {
    this.epoch += 1
    this.value = undefined
  }
  reset(): void {
    this.generation += 1
    this.invalidate()
    this.deletes.clear()
    this.pendingLookup = null
  }
  async trackRpc<T>(method: string, run: () => Promise<T>): Promise<T> {
    if (method === 'browserProfileSetDefault') {
      this.setDefaultSeq += 1
    }
    const isDelete = method === 'browserProfileDelete'
    let endDelete = (): void => {}
    if (isDelete) {
      this.invalidate()
      const gate = new Promise<void>((r) => {
        endDelete = () => {
          this.deletes.delete(gate)
          r()
        }
      })
      this.deletes.add(gate)
    }
    const { epoch, generation, setDefaultSeq } = this
    try {
      const res = await run()
      if (generation !== this.generation) {
        return res
      }
      const clean = this.epoch === epoch && this.deletes.size === 0
      if (method === 'browserProfileSetDefault') {
        this.epoch += 1
        this.value = clean && setDefaultSeq === this.setDefaultSeq ? readDefaultId(res) : undefined
      } else if (method === 'browserProfileList' && clean) {
        this.value = readDefaultId(res)
      } else if (isDelete && isObj(res) && res.deleted === true) {
        this.invalidate()
      }
      return res
    } catch (error) {
      if (generation === this.generation && (method === 'browserProfileSetDefault' || isDelete)) {
        this.invalidate()
      }
      throw error
    } finally {
      endDelete()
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
    retries = 2
  ): Promise<string | null> {
    if ((this.value !== undefined && this.deletes.size === 0) || !metadata || !isAvailable) {
      return Promise.resolve(this.value ?? null)
    }
    if (!this.pendingLookup) {
      const { generation } = this
      const clear = () => {
        this.pendingLookup = this.pendingLookup === lookup ? null : this.pendingLookup
      }
      const lookup = (async (): Promise<string | null> => {
        while (this.deletes.size > 0 && this.generation === generation) {
          await Promise.all(this.deletes)
        }
        if (this.generation !== generation || this.value !== undefined) {
          return this.generation === generation ? this.value! : null
        }
        const epoch = this.epoch
        try {
          const res = await request(metadata, 'browser.profileList', {})
          if (this.generation !== generation) {
            return null
          }
          if (this.deletes.size === 0 && (this.epoch === epoch || this.value !== undefined)) {
            return this.epoch === epoch ? (this.value = readDefaultId(res)) : this.value!
          }
        } catch (error: unknown) {
          const code = error instanceof BrowserError ? error.code : undefined
          const ok = code === 'method_not_found' || code === 'browser_profile_unavailable'
          if (this.generation === generation && !ok) {
            throw error
          }
          if (ok && this.generation === generation && this.epoch === epoch && !this.deletes.size) {
            this.value = null
          }
          return null
        }
        clear()
        if (retries <= 0) {
          throw new BrowserError('browser_unavailable', 'Default profile changed during lookup')
        }
        return this.resolve(metadata, isAvailable, request, retries - 1)
      })().finally(clear)
      this.pendingLookup = lookup
    }
    return this.pendingLookup
  }
}
