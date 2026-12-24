import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { WorkspaceSleepCoordinator, type WorkspaceSleepRuntime } from './workspace-sleep-runtime'

afterEach(() => setStructuredAgentSessionHost(null))

it('only a project move asks for chats to be paused without proof, and hears why one was not', async () => {
  const sleepWorkspace = vi.fn(async (...args: unknown[]) =>
    args[4] === true
      ? {
          stoppedSessionIds: ['left'],
          unprovenSessionIds: ['left'],
          failures: [{ reason: 'stop-unverifiable', moveRefusal: 'chat_running' }]
        }
      : { stoppedSessionIds: [], failures: [{ reason: 'stop-unverifiable' }] }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Sleep calls only this.
  setStructuredAgentSessionHost({ sleepWorkspace } as unknown as StructuredAgentSessionHost)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local Sleep with no queue or VM reads only these.
  const runtime = {
    workspaceLifecycle: null,
    workspaceSleepPlatform: null,
    listRepos: () => [],
    sleepTerminalsForWorktree: async () => ({ stoppedPtyIds: [], postStopVerified: true }),
    ensureStructuredAgentSessionHost: async () => {},
    notifyWorkspaceSleep: () => {},
    wakeRecordsForWorktree: () => []
  } as unknown as WorkspaceSleepRuntime
  const self = { kind: 'self' as const }
  const targets = [{ worktreeId: 'repo::/a', terminalHost: self, chatHosts: [self] }]
  const sleeps = new WorkspaceSleepCoordinator(runtime)

  const [moved] = await sleeps.sleep({ targets, projectMovePauseId: 'move' })
  expect(moved).toMatchObject({
    chatFailed: true,
    chatMoveRefusals: ['chat_running'],
    receipts: [{ unprovenSessionIds: ['left'] }]
  })
  const [slept] = await sleeps.sleep({ targets })
  expect(slept.chatFailed).toBe(true)
  expect(slept).not.toHaveProperty('chatMoveRefusals')
})
