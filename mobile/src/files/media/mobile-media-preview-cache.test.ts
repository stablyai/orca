import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import {
  lookupCachedMobileMediaUri,
  rememberCachedMobileMediaUri
} from './mobile-media-preview-cache'

const stat = { size: 9, mtime: 100, ctime: 100 }

describe('mobile media preview cache (#67980)', () => {
  // The cache is scoped per client, so a fresh client per test isolates its entries.
  let client: MobileFilePreviewRpcSender
  beforeEach(() => {
    client = {
      sendRequest: async () => ({
        id: 'x',
        ok: false,
        error: { code: 'unused', message: 'unused' }
      })
    }
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reuses the cached Blob URI only while size, mtime and ctime all match', () => {
    rememberCachedMobileMediaUri(client, 'k-1', stat, 'blob:1')?.release()

    expect(lookupCachedMobileMediaUri(client, 'k-1', { ...stat })?.uri).toBe('blob:1')
    expect(lookupCachedMobileMediaUri(client, 'k-1', { ...stat, ctime: undefined })).toBeNull()
  })

  it.each([
    ['size', { ...stat, size: 10 }],
    ['mtime', { ...stat, mtime: 200 }],
    ['ctime', { ...stat, ctime: 200 }]
  ])('drops and revokes the entry when %s changes', (_field, changed) => {
    rememberCachedMobileMediaUri(client, 'k-1', stat, 'blob:1')?.release()

    expect(lookupCachedMobileMediaUri(client, 'k-1', changed)).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1')
    expect(lookupCachedMobileMediaUri(client, 'k-1', stat)).toBeNull()
  })
})
