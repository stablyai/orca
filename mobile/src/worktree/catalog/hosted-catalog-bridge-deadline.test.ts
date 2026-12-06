import { afterEach, expect, it, vi } from 'vitest'
import {
  WORKTREE_PS_PAGE_MAX_BYTES,
  WORKTREE_PS_PAGES_RUNTIME_CAPABILITY
} from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import {
  createBridgePortPair,
  disposeBridgePortPair
} from '../../mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { isRpcRequestDeadline } from '../../transport/rpc/rpc-request-budget'
import { WorktreePageConnectionChanged } from './worktree-catalog-page-budget'
import { readHostedWorktreeCatalogSnapshot } from './worktree-catalog-page-read'

const row = {
  worktreeId: 'seed::/seeded',
  repoId: 'seed',
  repo: 'Seeded',
  branch: 'main',
  displayName: 'Seeded',
  path: '/seeded',
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null
}
const coverage = { current: [], lastStored: [], unknown: [], registrations: [], overflow: false }
const cursor = `pc_${'a'.repeat(43)}`
const maxBytes = WORKTREE_PS_PAGE_MAX_BYTES

async function bridgeFixture() {
  vi.useFakeTimers()
  let generation = 1
  const fake = createFakeRpcClient({ getGeneration: () => generation })
  const pair = createBridgePortPair({
    rpc: {
      ...fake,
      sendRequest(method, params, options) {
        if (method === 'status.get') {
          return Promise.resolve(
            rpcSuccess('status', { capabilities: [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY] })
          )
        }
        return fake.sendRequest(method, params, options)
      }
    }
  })
  await pair.flush()
  const room = pair.client.nativeRequestRoom()
  const readFrames = () => pair.readToShell().filter((frame) => frame.type === 'request')
  function assertCancelled(requestIndex: number) {
    expect(pair.readToShell()).toContainEqual(
      expect.objectContaining({
        type: 'cancel',
        target: 'request',
        id: readFrames()[requestIndex]?.id
      })
    )
  }
  return {
    ...pair,
    fake,
    room,
    readFrames,
    assertCancelled,
    changeAuthority: async () => {
      generation += 1
      fake.pushState('connected')
      await pair.flush()
    }
  }
}

afterEach(() => vi.useRealTimers())

it('types the page-local timeout and frees the bridge slot without replaying the initial request', async () => {
  const pair = await bridgeFixture()
  try {
    const answer = expect(
      readHostedWorktreeCatalogSnapshot(pair.client, undefined)
    ).rejects.toMatchObject({
      code: 'page_limit_time',
      retryable: true
    })
    await pair.flush()
    expect(pair.fake.requests.map(({ method }) => method)).toEqual(['worktree.ps'])
    expect(pair.client.nativeRequestRoom()).toBe(pair.room - 1)
    await vi.advanceTimersByTimeAsync(15_001)
    await pair.flush()
    await answer
    pair.assertCancelled(1)
    expect(pair.fake.requests).toHaveLength(1)
    expect(pair.client.nativeRequestRoom()).toBe(pair.room)

    const unrelated = pair.client
      .sendRequest('worktree.list', undefined, {
        signal: new AbortController().signal,
        timeoutMs: 20
      })
      .catch((error: unknown) => error)
    await pair.flush()
    await vi.advanceTimersByTimeAsync(20)
    const error = await unrelated
    expect(error).toMatchObject({ message: 'Promise settlement wait timed out' })
    expect(isRpcRequestDeadline(error)).toBe(false)
    expect(pair.client.nativeRequestRoom()).toBe(pair.room)
  } finally {
    await disposeBridgePortPair(pair)
  }
})

it.each([
  { changed: false, freshRetry: false },
  { changed: false, freshRetry: true },
  { changed: true, freshRetry: false },
  { changed: true, freshRetry: true }
])(
  'replays a continuation only within the same bridge authority ($changed, fresh: $freshRetry)',
  async ({ changed, freshRetry }) => {
    const pair = await bridgeFixture()
    const controller = new AbortController()
    const stop = new Error('cancel fixture read')
    try {
      const answer = readHostedWorktreeCatalogSnapshot(pair.client, undefined, controller.signal, {
        freshRetry
      })
      const outcome = changed
        ? freshRetry
          ? expect(answer).rejects.toBeInstanceOf(WorktreePageConnectionChanged)
          : expect(answer).resolves.toMatchObject({ snapshotId: 'replacement', worktrees: [] })
        : expect(answer).rejects.toBe(stop)
      await pair.flush()
      pair.fake.requests[0]?.resolve(
        rpcSuccess('first', {
          kind: 'full',
          snapshotId: 'first',
          worktreesPage: [row],
          enumerated: 2,
          totalCount: 2,
          truncated: false,
          coverage,
          page: { cursor, offset: 1, total: 2, done: false, maxBytes }
        })
      )
      await pair.flush()
      const offset = { page: { cursor, offset: 1 } }
      expect(pair.fake.requests[1]?.args[1]).toEqual(offset)
      if (changed) {
        await pair.changeAuthority()
      }
      await vi.advanceTimersByTimeAsync(15_001)
      await pair.flush()
      pair.assertCancelled(2)
      if (changed && freshRetry) {
        await outcome
        expect(pair.fake.requests).toHaveLength(2)
        expect(pair.client.nativeRequestRoom()).toBe(pair.room)
        return
      }
      expect(pair.fake.requests).toHaveLength(3)
      if (changed) {
        expect(pair.fake.requests[2]?.args[1]).toMatchObject({ page: { reader: 'host-list' } })
        pair.fake.requests[2]?.resolve(
          rpcSuccess('replacement', {
            snapshotId: 'replacement',
            enumerated: 0,
            totalCount: 0,
            truncated: false,
            worktrees: [],
            coverage,
            page: { done: true, maxBytes }
          })
        )
      } else {
        expect(pair.fake.requests[2]?.args[1]).toEqual(offset)
        controller.abort(stop)
        await pair.flush()
        pair.assertCancelled(3)
      }
      await pair.flush()
      await outcome
      expect(pair.fake.requests).toHaveLength(3)
      expect(pair.client.nativeRequestRoom()).toBe(pair.room)
    } finally {
      await disposeBridgePortPair(pair)
    }
  }
)

it('stops after the one directed replay even if the overall deadline has time left', async () => {
  const pair = await bridgeFixture()
  try {
    const answer = expect(
      readHostedWorktreeCatalogSnapshot(pair.client, undefined)
    ).rejects.toMatchObject({
      code: 'page_limit_time',
      retryable: true
    })
    await pair.flush()
    pair.fake.requests[0]?.resolve(
      rpcSuccess('first', {
        kind: 'full',
        snapshotId: 'first',
        worktreesPage: [row],
        enumerated: 2,
        totalCount: 2,
        truncated: false,
        coverage,
        page: { cursor, offset: 1, total: 2, done: false, maxBytes }
      })
    )
    await pair.flush()
    await vi.advanceTimersByTimeAsync(30_001)
    await pair.flush()
    await answer
    pair.assertCancelled(2)
    pair.assertCancelled(3)
    expect(pair.fake.requests.map(({ args }) => args[1])).toEqual([
      expect.objectContaining({ page: { reader: 'host-list', maxBytes } }),
      { page: { cursor, offset: 1 } },
      { page: { cursor, offset: 1 } }
    ])
    expect(pair.client.nativeRequestRoom()).toBe(pair.room)
  } finally {
    await disposeBridgePortPair(pair)
  }
})

it('spends only the remaining wall-clock budget before cancelling a late continuation', async () => {
  const pair = await bridgeFixture()
  const total = 8
  try {
    const answer = expect(
      readHostedWorktreeCatalogSnapshot(pair.client, undefined)
    ).rejects.toMatchObject({
      code: 'page_limit_time'
    })
    await pair.flush()
    for (let offset = 1; offset <= 6; offset += 1) {
      await vi.advanceTimersByTimeAsync(14_000)
      pair.fake.requests[offset - 1]?.resolve(
        rpcSuccess('slice', {
          kind: 'full',
          snapshotId: 'late',
          worktreesPage: [{ ...row, worktreeId: `seed::/${offset}` }],
          ...(offset === 1
            ? { enumerated: total, totalCount: total, truncated: false, coverage }
            : {}),
          page: { cursor, offset, total, done: false, maxBytes }
        })
      )
      await pair.flush()
    }
    expect(pair.fake.requests[6]?.args[1]).toMatchObject({ page: { cursor, offset: 6 } })
    await vi.advanceTimersByTimeAsync(6_001)
    await pair.flush()
    await answer
    pair.assertCancelled(7)
    expect(pair.fake.requests).toHaveLength(7)
    expect(pair.client.nativeRequestRoom()).toBe(pair.room)
  } finally {
    await disposeBridgePortPair(pair)
  }
})
