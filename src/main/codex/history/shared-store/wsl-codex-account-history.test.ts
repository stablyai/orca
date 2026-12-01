import { expect, it, vi } from 'vitest'
import { WslCodexAccountHistoryLaunches } from './wsl-codex-account-history'
import type { WslHistoryGuestSession } from './wsl-codex-history-guest'
import type { WslHistoryRequest, WslHistoryResult } from './wsl-codex-history-protocol'

const launch = {
  distro: 'Ubuntu',
  storeHome: '/home/orca/.codex',
  sourceHome: '/mnt/history/.codex',
  launchedHome: '/home/orca/account',
  accountHomes: ['/home/orca/account'],
  shared: true
}

function guest(
  handle: (
    request: WslHistoryRequest,
    signal: AbortSignal
  ) => WslHistoryResult | Promise<WslHistoryResult>
) {
  const closed = Promise.withResolvers<void>()
  const session: WslHistoryGuestSession = {
    closed: closed.promise,
    retired: closed.promise,
    close: closed.resolve,
    request: (request, { signal }) => ({
      id: 1,
      ready: Promise.resolve(false),
      result: Promise.resolve(handle(request, signal))
    })
  }
  return session
}

it('defers recovery after a guest disconnect until the next explicit launch', async () => {
  const operations: string[] = []
  const importing = Promise.withResolvers<WslHistoryResult>()
  let cancelled: AbortSignal | undefined
  const first = guest((request, signal) => {
    operations.push(request.op)
    if (request.op === 'import') {
      cancelled = signal
      return importing.promise
    }
    return { result: 'shared' }
  })
  const second = guest((request) => {
    operations.push(request.op)
    return { result: 'imported' }
  })
  const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const history = new WslCodexAccountHistoryLaunches(open)

  await history.prepareLaunch(launch, null)
  expect(open).not.toHaveBeenCalled()
  const foreground = Promise.withResolvers<void>()
  await history.prepareLaunch(launch, foreground.promise)
  expect(operations).toEqual(['pass'])
  foreground.resolve()
  await vi.waitFor(() => expect(operations).toEqual(['pass', 'import']))
  first.close()
  await first.closed
  expect(cancelled?.aborted).toBe(true)
  importing.resolve({ result: 'stopped' })
  await history.prepareLaunch(launch, null)
  expect(open).toHaveBeenCalledTimes(1)
  expect(operations).toEqual(['pass', 'import'])

  await history.prepareLaunch(launch, Promise.resolve())
  await second.closed
  expect(open).toHaveBeenCalledTimes(2)
  expect(operations).toEqual(['pass', 'import', 'has-markers', 'import'])
})

it('cancels an import when its source becomes ineligible and retires the drained guest', async () => {
  const importing = Promise.withResolvers<AbortSignal>()
  const session = guest((request, signal) => {
    if (request.op !== 'import') {
      return { result: 'pending' }
    }
    importing.resolve(signal)
    return new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ result: 'stopped' }), { once: true })
    })
  })
  const open = vi.fn().mockResolvedValue(session)
  const history = new WslCodexAccountHistoryLaunches(open)
  await history.prepareLaunch({ ...launch, accountHomes: [] }, Promise.resolve())
  const signal = await importing.promise
  history.cancelImports(() => false)
  expect(signal.aborted).toBe(true)
  await session.closed
  expect(open).toHaveBeenCalledTimes(1)
})
