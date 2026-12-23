// A stopped WSL distro refuses status polls (E9). Only the user opening this screen, pull-to-refresh
// or Retry may start it: never a poll, a refocus, a shell remount, a relaunch restore or a list of
// many workspaces.
import { describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { HostQueryTarget } from '../../query/host-query-key'
import { noteUserOpen } from '../../query/user-open-intent'
import {
  gitStatusOpenKey,
  gitStatusQuery,
  gitStatusSummaryQuery,
  type GitStatusRead
} from './mobile-git-status-query'

const target: HostQueryTarget = { exec: 'local', worktree: 'repo-1::C:\\src\\app' }
const shown: GitStatusRead = { kind: 'unavailable' }

async function sentWake(
  query: typeof gitStatusQuery | typeof gitStatusSummaryQuery,
  previous: GitStatusRead | undefined,
  live: boolean,
  previousFromStore = false
): Promise<boolean> {
  const client = createFakeRpcClient()
  void query.fetch(client, target, {}, previous, { live, previousFromStore, hostId: 'h' })
  await vi.waitFor(() => expect(client.requests[0]).toBeDefined())
  const params: unknown = client.requests[0]!.args[1]
  return (
    typeof params === 'object' &&
    params !== null &&
    'wakeWslDistro' in params &&
    params.wakeWslDistro === true
  )
}

describe('which status reads may start a stopped WSL distro', () => {
  it('the first read after the user opened the screen, and only that one', async () => {
    noteUserOpen(gitStatusOpenKey(target.worktree!))
    expect(await sentWake(gitStatusQuery, undefined, false)).toBe(true)
    expect(await sentWake(gitStatusQuery, shown, false)).toBe(false)
  })

  it('a poll an hour after an open whose read never ran', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    noteUserOpen(gitStatusOpenKey(target.worktree!))
    vi.setSystemTime(Date.now() + 60 * 60_000)
    const woke = await sentWake(gitStatusQuery, shown, false)
    vi.useRealTimers()
    expect(woke).toBe(false)
  })

  it('a reconnect after pull-to-refresh took the open', async () => {
    noteUserOpen(gitStatusOpenKey(target.worktree!))
    expect(await sentWake(gitStatusQuery, shown, true)).toBe(true)
    expect(await sentWake(gitStatusQuery, shown, false)).toBe(false)
  })

  it('a refocus after that waking read failed, so no copy is held', async () => {
    noteUserOpen(gitStatusOpenKey(target.worktree!))
    await sentWake(gitStatusQuery, undefined, false)
    expect(await sentWake(gitStatusQuery, undefined, false)).toBe(false)
  })

  it.each([
    ['a shell remount with no copy', gitStatusQuery, undefined, false, false, false],
    ['a relaunch restoring a stored copy', gitStatusQuery, shown, false, true, false],
    ['pull-to-refresh or Retry', gitStatusQuery, shown, true, false, true],
    ['a poll or refocus', gitStatusQuery, shown, false, false, false],
    ['a list opening', gitStatusSummaryQuery, undefined, false, false, false],
    ['a list refresh', gitStatusSummaryQuery, shown, true, false, true]
  ])('%s', async (_kind, query, previous, live, fromStore, wakes) => {
    expect(await sentWake(query, previous, live, fromStore)).toBe(wakes)
  })
})
