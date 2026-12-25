import { expect, it } from 'vitest'
import { WorkspaceSleepCoordinator, type WorkspaceSleepRuntime } from './workspace-sleep-runtime'

const self = { kind: 'self' as const }

it.each([
  ['ended, though the rest could not be verified', ['pty-1'], true],
  ['were not running', [], undefined]
])('tells a move when terminals %s', async (_, stoppedPtyIds, terminalsStopped) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local Sleep with no queue or VM reads only these.
  const runtime = {
    workspaceLifecycle: null,
    workspaceSleepPlatform: null,
    listRepos: () => [],
    sleepTerminalsForWorktree: async () => ({
      stoppedPtyIds,
      postStopVerified: false,
      postStopFailure: 'terminal_worktree_sleep_still_live'
    }),
    ensureStructuredAgentSessionHost: async () => {},
    notifyWorkspaceSleep: () => {},
    wakeRecordsForWorktree: () => []
  } as unknown as WorkspaceSleepRuntime
  const [outcome] = await new WorkspaceSleepCoordinator(runtime).sleep({
    targets: [{ worktreeId: 'repo::/a', terminalHost: self, chatHosts: [self] }]
  })
  expect(outcome?.failure).toBe('terminal_worktree_sleep_still_live')
  expect(outcome?.terminalsStopped).toBe(terminalsStopped)
})
