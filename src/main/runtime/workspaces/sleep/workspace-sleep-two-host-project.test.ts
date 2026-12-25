import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionWorkspaceSleepResult } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { wslMoveSleepFailures } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-sleep-failures'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'two-host-project-'))
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  rmSync(root, { recursive: true, force: true })
})

/** One project id saved here and on an SSH host, with a saved workspace whose folder is gone. */
async function pauseRemovedWorkspace(chats: AgentSessionWorkspaceSleepResult) {
  const row = { id: 'twin', path: root, displayName: 'twin', badgeColor: '', addedAt: 0 }
  const repos: Repo[] = [row, { ...row, connectionId: 'ssh-1', executionHostId: 'ssh:ssh-1' }]
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => repos,
    getRepo: () => repos[0]
  })
  const runtime = new OrcaRuntimeService(store)
  // The queue a build with `ORCA_SIDEBAR_INPUTS=main` has.
  Object.assign(runtime, { workspaceLifecycle: new WorkspaceLifecycleQueue() })
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const sleepWorkspace = vi.fn(async (..._args: unknown[]) => chats)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Sleep calls only this.
  setStructuredAgentSessionHost({ sleepWorkspace } as unknown as StructuredAgentSessionHost)
  const worktreeId = `twin::${join(root, 'gone')}`
  const self = { kind: 'self' as const }
  const outcomes = await runtime.sleepWorkspaces({
    projectMovePauseId: 'move',
    targets: [{ worktreeId, terminalHost: self, chatHosts: [self] }]
  })
  // The queue could not place it, so Sleep itself never reached its chats.
  expect(outcomes).toEqual([
    { worktreeId, failure: 'selector_not_found', chatFailed: false, receipts: [] }
  ])
  expect(sleepWorkspace).not.toHaveBeenCalled()
  const result = await wslMoveSleepFailures(outcomes, {
    store,
    pausedIds: [],
    exitCheckFollows: true,
    distroRunningState: async () => 'unverifiable',
    stopChats: (id) => runtime.stopLocalWorkspaceChats(id),
    refreshTerminals: async () => true,
    hasLiveTerminal: () => false
  })
  // As a move, so a chat an earlier run left without proof may pause.
  expect(sleepWorkspace.mock.calls).toEqual([[worktreeId, false, undefined, undefined, true]])
  return { worktreeId, result }
}

it('a move skips it once its chats were stopped here', async () => {
  const { result } = await pauseRemovedWorkspace({
    stoppedSessionIds: ['left'],
    unprovenSessionIds: ['left']
  })
  expect(result).toEqual({ failedWorktreeIds: [], unprovenChatIds: ['left'] })
})

it('a move refuses it when a chat here did not stop', async () => {
  const { worktreeId, result } = await pauseRemovedWorkspace({
    stoppedSessionIds: [],
    failures: [{ sessionId: 'chat', reason: 'stop-unverifiable', moveRefusal: 'chat_running' }]
  })
  expect(result).toEqual({ failedWorktreeIds: [worktreeId], pauseReason: 'chat_running' })
})
