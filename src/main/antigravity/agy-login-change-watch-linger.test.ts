import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The watch lifecycle alone: the store, its reads and what gets published count what they do.
const state = vi.hoisted(() => {
  const published: string[] = []
  return {
    home: '',
    store: '',
    login: 'A',
    reads: 0,
    gate: Promise.resolve(),
    flagGate: Promise.resolve(),
    ready: Promise.resolve(),
    published,
    epoch: 0,
    watches: 0,
    open: 0,
    change: (_name: string | null): void => {},
    fail: (): void => {},
    failFlag: (): void => {}
  }
})

vi.mock('../filesystem/directory-entry-watch', () => ({
  watchDirectoryEntries: (
    dir: string,
    _names: readonly string[],
    onChange: (name: string | null) => void,
    onError: () => void
  ) => {
    if (dir.endsWith('.gemini')) {
      state.failFlag = onError
      return { close: () => {}, ready: Promise.resolve() }
    }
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
    return { close, ready: state.ready }
  }
}))

// The flag watch is real, so its own error callback runs; only the slot it reads is driven here.
vi.mock('./agy-unified-flag-watch', async (original) => ({
  ...(await original<object>()),
  readAgyUnifiedFlagChange: async () => {
    await state.flagGate
  },
  agyUnifiedSlotEpoch: () => state.epoch,
  syncAgyUnifiedFlagSlot: async () => {}
}))

vi.mock('./native-file-credentials', async (original) => ({
  ...(await original<object>()),
  antigravityUsesFileStoreAsync: async () => false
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
  reconcileInAppAgyDirectLogin: async (sync: (snapshots: Map<string, unknown>) => void) => {
    sync(new Map([[state.store, { contents: state.login }]]))
    return false
  }
}))

const { followAgyLoginChanges, reconcileAgyLoginWatchAfterInAppSignIn } =
  await import('./agy-login-change-watch')

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  state.home = await mkdtemp(join(tmpdir(), 'agy-login-linger-'))
  state.store = join(state.home, 'store')
  await mkdir(state.store)
  Object.assign(state, { login: 'A', reads: 0, gate: Promise.resolve(), published: [], watches: 0 })
  Object.assign(state, { open: 0, epoch: 0, flagGate: Promise.resolve() })
  state.ready = Promise.resolve()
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

it('stops a lingering watch when the unified flag watch fails', async () => {
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  first.release()
  state.failFlag()
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})

it('stops rather than lingers once the unified flag watch was lost', async () => {
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  state.failFlag()
  await vi.advanceTimersByTimeAsync(500)
  await new Promise((resolve) => setImmediate(resolve))
  expect(state.reads).toBe(2)
  first.release()
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})

it('stops a lingering watch when an in-app sign-in reconciles', async () => {
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  first.release()
  await reconcileAgyLoginWatchAfterInAppSignIn()
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})

it('stops rather than lingers while a change a moved slot left unread is queued', async () => {
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  let flagRead!: () => void
  state.flagGate = new Promise((resolve) => (flagRead = resolve))
  state.change('token')
  await vi.advanceTimersByTimeAsync(500)
  state.epoch += 1
  flagRead()
  await new Promise((resolve) => setImmediate(resolve))
  first.release()
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})

it('reads nothing for a setup a stop overtook', async () => {
  let watchReady!: () => void
  state.ready = new Promise((resolve) => (watchReady = resolve))
  const first = followAgyLoginChanges(() => {}, 30_000)
  await vi.waitFor(() => expect(state.watches).toBe(1))
  first.release()
  watchReady()
  await first.ready
  expect(state.reads).toBe(0)
})

it('stops rather than lingers while a failed watch is being set up again', async () => {
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  let watchReady!: () => void
  state.ready = new Promise((resolve) => (watchReady = resolve))
  state.fail()
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.waitFor(() => expect(state.watches).toBe(2))
  first.release()
  watchReady()
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})

it('stops rather than lingers while a change made during a check waits to settle', async () => {
  const first = followAgyLoginChanges(() => {}, 30_000)
  await first.ready
  let flagRead!: () => void
  state.flagGate = new Promise((resolve) => (flagRead = resolve))
  state.login = 'B'
  state.change('token')
  await vi.advanceTimersByTimeAsync(500)
  state.change('token')
  flagRead()
  await vi.waitFor(() => expect(state.published).toEqual(['A', 'B']))
  first.release()
  expect([state.open, vi.getTimerCount()]).toEqual([0, 0])
})
