import { afterEach, expect, it, vi } from 'vitest'
import {
  publishPageDeviceStore,
  type PageDeviceStore
} from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  addMobileNativeChatDraftImages,
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  readLocalImage,
  stageImage,
  releaseLocalImage
} from './mobile-native-chat-image-retry-cache'

const part = 491_520
const mime = 'image/png'
function cache() {
  const rows = new Map<string, string>()
  const store: PageDeviceStore = {
    available: () => true,
    write: vi.fn<PageDeviceStore['write']>(async (_table, ops) => {
      for (const { key, value } of ops) {
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, value)
        }
      }
      return { written: true }
    }),
    read: vi.fn<PageDeviceStore['read']>(async (_table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(key) ?? null)
    }))
  }
  publishPageDeviceStore(store)
  return { store, rows }
}
afterEach(() => publishPageDeviceStore(null))

it.each([part, part * 2, 24 * 1024 * 1024])(
  'round trips %i characters in bounded batches',
  async (size) => {
    const { store, rows } = cache()
    const bytes = 'A'.repeat(size)
    const local = await stageImage(bytes, mime)
    expect(rows.size).toBe(Math.ceil(size / part))
    expect(await readLocalImage(local!)).toBe(bytes)
    expect(vi.mocked(store.write).mock.calls.every(([, ops]) => ops.length === 1)).toBe(true)
    expect(vi.mocked(store.read).mock.calls.every(([, keys]) => keys.length <= 4)).toBe(true)
  }
)
it('canonicalizes padding, keeps bridge errors retryable and detects truncated or evicted rows', async () => {
  const { store, rows } = cache()
  const local = await stageImage('YQ', mime)
  const key = [...rows.keys()][0]!
  expect(rows.get(key)).toBe('YQ==')
  rows.set(key, 'YQ')
  vi.mocked(store.read)
    .mockResolvedValueOnce({ status: 'unavailable' })
    .mockRejectedValueOnce(new Error('disconnected'))
  expect(await readLocalImage(local!)).toBeUndefined()
  expect(await readLocalImage(local!)).toBeUndefined()
  expect(await readLocalImage(local!)).toBe('YQ==')
  rows.set(key, 'YWJjYWJj')
  expect(await readLocalImage(local!)).toBeNull()
  rows.clear()
  expect(await readLocalImage(local!)).toBeNull()
})
it('rejects missing base64 data even when the padded length would match', async () => {
  const { rows } = cache()
  const local = await stageImage('YWJj', mime)
  const key = [...rows.keys()][0]!
  rows.set(key, 'YWI')
  expect(await readLocalImage(local!)).toBeNull()
  rows.set(key, 'YWI=')
  expect(await readLocalImage(local!)).toBeNull()
})
it('rolls back a partial write before retrying from memory', async () => {
  const { rows, store } = cache()
  const write = store.write
  store.write = async (table, ops) =>
    ops[0]?.value && rows.size ? { written: false, refusal: 'unavailable' } : write(table, ops)
  const bytes = 'A'.repeat(part + 4)
  const local = await stageImage(bytes, mime)
  expect(await readLocalImage(local!)).toBe(bytes)
  await vi.waitFor(() => expect(rows.size).toBe(0))
  releaseLocalImage(local!)
})
it('counts unpublished and live fallback bytes, freeing capacity when the draft closes', async () => {
  const scope = 'budget'
  const local = await stageImage('A'.repeat(24 * 1024 * 1024), mime)
  expect(await stageImage('YQ', mime)).toBeNull()
  addMobileNativeChatDraftImages(mobileNativeChatDraftDestination(scope), [
    { path: '', previewUri: '', local: local! }
  ])
  releaseLocalImage(local!, true)
  expect(await stageImage('YQ', mime)).toBeNull()
  closeMobileNativeChatEditInputs(scope)
  const next = await stageImage('YQ', mime)
  expect(next?.bytes).toBe('YQ==')
  releaseLocalImage(next!)
})
