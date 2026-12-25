import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createCommand } from '../execution/browser-client-page-command-executor-test-harness'
import { wakeBrowserClientPage } from './browser-client-page-memory-registry'
import { hostUnshownPage } from './browser-client-page-metadata-publisher.test-fixture'

const restoreAt = (url: string) => ({
  type: 'restorePage' as const,
  browserProfileId: 'profile-a',
  executionHostKey: 'execution-host-a',
  url
})

let page: Awaited<ReturnType<typeof hostUnshownPage>>

beforeEach(async () => {
  vi.useFakeTimers()
  page = await hostUnshownPage(() => vi.advanceTimersByTimeAsync(5_000))
})
afterEach(async () => {
  await page.close()
  vi.useRealTimers()
})

it('sends an unshown page its address once, and nothing while it stays the same', async () => {
  page.guestShows({ url: 'https://example.com/docs', title: 'Docs' })
  await vi.advanceTimersByTimeAsync(0)
  page.guestShows({ revision: 2 })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(page.sent).toHaveLength(1)
  expect(page.sent[0]).toMatchObject({ url: 'https://example.com/docs', title: 'Docs' })
  expect(vi.getTimerCount()).toBe(0)
  // What a remade page reopens at.
  expect(page.executor.snapshotPageInventory()[0]?.currentUrl).toBe('https://example.com/docs')
})

it('sends what a lost lease dropped once it is back, without retrying forever', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  // A server that already has a newer revision refuses, the way a lost lease does.
  page.answerWith(async () => ({ accepted: false }))
  page.guestShows({ url: 'https://example.com/lost', title: 'Lost' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(vi.getTimerCount()).toBe(0)
  page.sent.length = 0
  page.answerWith(async () => ({ accepted: true }))
  page.executor.pageMetadata.sendUnsent()
  page.executor.pageMetadata.sendUnsent()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(page.sent).toMatchObject([{ url: 'https://example.com/lost' }])
  warn.mockRestore()
})

it('sends at once, as use of the host, when someone starts watching a page', async () => {
  for (let tick = 1; tick <= 20; tick += 1) {
    page.guestShows({ url: 'https://example.com/', title: `Tick ${tick}` })
    await vi.advanceTimersByTimeAsync(10)
  }
  expect(page.sent.at(-1)?.title).not.toBe('Tick 20')
  page.guestShows({ watched: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(page.sent.at(-1)?.title).toBe('Tick 20')
  expect(page.passive.at(-1)).toBe(false)
})

it('retries what follows a command even after an outage used up the retries', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  page.answerWith(() => Promise.reject(new Error('placement required')))
  page.guestShows({ url: 'https://example.com/', title: 'Quiet' })
  await vi.advanceTimersByTimeAsync(60_000)
  page.sent.length = 0
  page.executor.pageMetadata.commandSettled('page-a')
  await vi.advanceTimersByTimeAsync(0)
  page.answerWith(async () => ({ accepted: true }))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(page.sent).toHaveLength(2)
  warn.mockRestore()
})

it('keeps the address of a page being reopened while its new guest is still blank', async () => {
  const known = 'https://example.com/saved'
  await page.executor.handle(
    { ...createCommand('createPage'), browserPageId: 'page-b', command: restoreAt(known) },
    new AbortController().signal
  )
  page.guestShows({ browserPageId: 'page-b' })
  expect(await wakeBrowserClientPage('page-b')).toBe(true)
  page.guestShows({ loading: true })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(page.sent).toEqual([])
  expect(page.executor.snapshotPageInventory().map((entry) => entry.currentUrl)).toContain(known)
})

it('holds a blank page whose address is too long to send', async () => {
  page.guestShows({ openingUrl: `https://example.com/${'x'.repeat(9_000)}`, loading: true })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(page.sent).toEqual([])
})

it('keeps naming a failed address through its retry, not the document before it', async () => {
  const failed = 'https://down.example.com/'
  page.guestShows({ url: 'https://example.com/before', title: 'Before' })
  page.guestShows({ loadError: { code: -102, description: 'refused', validatedUrl: failed } })
  await vi.advanceTimersByTimeAsync(5_000)
  page.guestShows({ loadError: null, loading: true })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(page.sent.at(-1)).toMatchObject({ url: failed, loading: true })
  page.guestShows({ url: failed, title: 'Up', loading: false, navigationRevision: 2 })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(page.sent.at(-1)).toMatchObject({ url: failed, title: 'Up', loading: false })
})

it('would reopen at an address still loading, but does not publish it', async () => {
  const opening = 'https://slow.example.com/'
  page.guestShows({ openingUrl: opening, loading: true })
  await vi.advanceTimersByTimeAsync(5_000)
  // A blank page would erase the address an older server saved before sending it here.
  expect(page.sent).toEqual([])
  expect(page.executor.snapshotPageInventory()[0]?.currentUrl).toBe(opening)
  page.guestShows({ url: 'https://example.com/', openingUrl: null, loading: false })
  page.guestShows({ openingUrl: opening, loading: true })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(page.sent.at(-1)).toMatchObject({ url: 'https://example.com/', loading: true })
  expect(page.executor.snapshotPageInventory()[0]?.currentUrl).toBe(opening)
})

it('clears the icon of a reopened page only when its new guest is on another site', async () => {
  const command = restoreAt('https://example.com/saved')
  await page.executor.handle(
    { ...createCommand('createPage'), browserPageId: 'page-b', command },
    new AbortController().signal
  )
  expect(await wakeBrowserClientPage('page-b')).toBe(true)
  page.guestShows({ browserPageId: 'page-b', url: 'https://example.com/saved', icon: undefined })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(page.sent.at(-1)).not.toHaveProperty('faviconUrl')
  page.guestShows({ url: 'http://localhost:3000/' })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(page.sent.at(-1)).toMatchObject({ url: 'http://localhost:3000/', faviconUrl: null })
})

it('reaches every waiting page when those ahead of it closed', async () => {
  const ids = Array.from({ length: 18 }, (_, index) => `page-${index}`)
  for (const id of ids) {
    await page.open(id)
  }
  await vi.advanceTimersByTimeAsync(5_000)
  page.sent.length = 0
  const release = Promise.withResolvers<{ accepted: boolean }>()
  page.answerWith(() => release.promise)
  page.guestShows({ url: 'https://example.com/', title: 'Changed' })
  ids.forEach((id) => page.notify(id))
  await vi.advanceTimersByTimeAsync(0)
  expect(page.sent).toHaveLength(8)
  await Promise.all(ids.slice(8, 17).map((id) => page.executor.retirePage(id, 7)))
  release.resolve({ accepted: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(page.sent.map((params) => params.browserPageId)).toContain('page-17')
})

it('never sends an extension page’s address, title or icon', async () => {
  page.guestShows({
    url: 'chrome-extension://eiaeiblijfjekdanodkjadfinkhbfgcd/vault.html?account=work',
    title: '1Password — Work Vault',
    icon: 'data:image/png;base64,EXTENSION_ICON'
  })
  page.guestShows({ loading: true })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(page.sent.at(-1)).toMatchObject({ url: 'about:blank', title: '', faviconUrl: null })
  expect(JSON.stringify(page.sent)).not.toMatch(/chrome-extension|1Password|EXTENSION_ICON/)
})
