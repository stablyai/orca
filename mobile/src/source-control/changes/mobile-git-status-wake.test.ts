// A stopped WSL distro refuses status polls (E9); only the user opening this screen, pull-to-refresh
// or Retry may start it, never a poll, a refocus, a relaunch restore or a list of many workspaces.
import { describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { HostQueryTarget } from '../../query/host-query-key'
import {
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
  it.each([
    ['the screen opening', gitStatusQuery, undefined, false, false, true],
    ['a relaunch restoring a stored copy', gitStatusQuery, shown, false, true, false],
    ['pull-to-refresh or Retry', gitStatusQuery, shown, true, false, true],
    ['a poll or refocus', gitStatusQuery, shown, false, false, false],
    ['a list opening', gitStatusSummaryQuery, undefined, false, false, false],
    ['a list refresh', gitStatusSummaryQuery, shown, true, false, true]
  ])('%s', async (_kind, query, previous, live, fromStore, wakes) => {
    expect(await sentWake(query, previous, live, fromStore)).toBe(wakes)
  })
})
