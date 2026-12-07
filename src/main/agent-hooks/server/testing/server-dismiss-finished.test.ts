import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentHookServer, _internals } from '../agent-hook-server'
import { GOOD_PANE, OLD_PANE, PANE } from './server.test-fixtures'
import type { AgentStatusClearIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: () => ({ nth_repo_added: 2 })
}))

let userDataPath: string
let server: AgentHookServer

beforeEach(async () => {
  _internals.resetCachesForTests()
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-dismiss-finished-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath })
})

afterEach(() => {
  server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

// Dismissal deletes rows, so it must never reach a working agent or another workspace.
it('drops only the Done rows of the named workspace and clears them even though Done', () => {
  const report = (paneKey: string, worktreeId: string, state: 'working' | 'done'): void => {
    server.ingestTerminalStatus({
      paneKey,
      worktreeId,
      payload: { state, prompt: paneKey, agentType: 'claude' }
    })
  }
  report(PANE, 'wt-1', 'done')
  report(GOOD_PANE, 'wt-1', 'working')
  report(OLD_PANE, 'wt-2', 'done')
  const clears: AgentStatusClearIpcPayload[] = []
  server.subscribePaneStatusClear((clear) => clears.push(clear))

  expect(server.dismissFinishedStatusEntries('wt-1')).toEqual([PANE])

  const shown = server
    .getStatusSnapshot()
    .filter((row) => row.providerSessionOnly !== true)
    .map((row) => row.paneKey)
  expect(shown.sort()).toEqual([GOOD_PANE, OLD_PANE].sort())
  expect(clears).toEqual([{ paneKey: PANE, dismissed: true }])
})
