import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The watch lifecycle alone: the store, its reads and what gets published count what they do.
const state = vi.hoisted(() => ({
  home: '',
  store: '',
  login: 'A',
  reads: 0,
  gate: Promise.resolve(),
  published: new Array<string>(),
  flagLost: false,
  watches: 0,
  open: 0,
  change: (_name: string | null): void => {},
  fail: (): void => {}
}))

vi.mock('../filesystem/directory-entry-watch', () => ({
  watchDirectoryEntries: (
    _dir: string,
    _names: readonly string[],
    onChange: (name: string | null) => void,
    onError: () => void
  ) => {
    state.watches += 1
    state.open += 1
    let open = true
    const close = (): void => {
      if (open) {
        open = false
        state.open -= 1
      }
    }
    state.change = onChange
    state.fail = () => (close(), onError())
    return { close, ready: Promise.resolve() }
  }
}))

vi.mock('./agy-unified-flag-watch', () => ({
  attachAgyUnifiedFlagWatch: async () => {},
  releaseAgyUnifiedFlagWatch: () => {},
  readAgyUnifiedFlagChange: async () => undefined,
  agyUnifiedSlotEpoch: () => 0,
  agyUnifiedFlagLost: () => state.flagLost,
  syncAgyUnifiedFlagSlot: async () => {}
}))

vi.mock('./agy-login-store-snapshot', () => ({
  agyLoginHome: () => state.home,
  agyLoginStores: (home: string) => [{ dir: state.store, files: ['token'], keychain: false, home }],
  readAgyLoginStoreSnapshot: async () => {
    state.reads += 1
    await state.gate
    return { contents: state.login, grantId: state.login, readable: true, uncertain: false }
  },
  resolveEffectiveDirectLoginSnapshot: (_stores: unknown, seen: Map<string, unknown>) =>
    [...seen.values()][0],
  publishAgyLoginStoreChange: async (effective?: { contents: string }) => {
    state.published.push(effective?.contents ?? 'none')
    return true
  },
  reconcileInAppAgyDirectLogin: async () => false
}))

const { followAgyLoginChanges } = await import('./agy-login-change-watch')

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  state.home = await mkdtemp(join(tmpdir(), 'agy-login-linger-'))
  state.store = join(state.home, 'store')
  await mkdir(state.store)
  Object.assign(state, { login: 'A', reads: 0, gate: Promise.resolve(), published: [], watches: 0 })
  Object.assign(state, { open: 0, flagLost: false })
})

afterEach(async () => {
  // Stops anything still lingering, so no watch outlives its test.
  const stop = followAgyLoginChanges(() => {})
  stop.release()
  await stop.ready
  vi.useRealTimers()
  await rm(state.home, { recursive: true, force: true })
})

it('reuses a quiet watch within its linger without registering or reading, then drops it', async () => {
  const first = followAgyLoginChanges(() => {}, 1_000)
  await first.ready
  first.release()
  await vi.advanceTimersByTimeAsync(999)
  const second = followAgyLoginChanges(() => {}, 1_000)
  await second.ready
  expect([state.watches, state.reads, state.open]).toEqual([1, 1, 1])
  second.release()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(state.open).toBe(0)
})

it('drops a lingering watch on a change, and never closes the next follow later', async () => {
  const first = followAgyLoginChanges(() => {}, 1_000)
  await first.ready
  first.release()
  state.login = 'B'
  state.change('token')
  expect(state.open).toBe(0)

  const second = followAgyLoginChanges(() => {})
  await second.ready
  await vi.advanceTimersByTimeAsync(5_000)
  expect(state.open).toBe(1)
  expect(state.published).toEqual(['A', 'B'])
  second.release()
})

it('stops at once when released before its setup settles', async () => {
  let readDone!: () => void
  state.gate = new Promise((resolve) => (readDone = resolve))
  const first = followAgyLoginChanges(() => {}, 1_000)
  await vi.waitFor(() => expect([state.open, state.reads]).toEqual([1, 1]))
  first.release()
  readDone()
  await first.ready
  expect([state.open, state.published]).toEqual([0, []])
})

it('stops rather than registering again when a lingering watch fails', async () => {
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  first.release()
  state.fail()
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})

it('stops rather than watching further down when a folder on the way appears while lingering', async () => {
  state.store = join(state.store, 'nested')
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  first.release()
  state.change('nested')
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})

it('stops rather than lingers once the unified flag watch was lost', async () => {
  state.flagLost = true
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  first.release()
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})
