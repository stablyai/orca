import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { WorkspaceSleepCoordinator, type WorkspaceSleepRuntime } from './workspace-sleep-runtime'

const self = { kind: 'self' as const }
const targets = [{ worktreeId: 'repo::/a', terminalHost: self, chatHosts: [self] }]

afterEach(() => setStructuredAgentSessionHost(null))

function sleepRuntime(
  terminals: Partial<RuntimeWorktreeTerminalSleepResult>
): WorkspaceSleepRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local Sleep with no queue or VM reads only these.
  return {
    workspaceLifecycle: null,
    workspaceSleepPlatform: null,
    listRepos: () => [],
    sleepTerminalsForWorktree: async () => terminals,
    ensureStructuredAgentSessionHost: async () => {},
    notifyWorkspaceSleep: () => {},
    wakeRecordsForWorktree: () => []
  } as unknown as WorkspaceSleepRuntime
}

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
  const runtime = sleepRuntime({ stoppedPtyIds: [], postStopVerified: true })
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

it('says its terminals ended when it could not verify the rest, and nothing when none ran', async () => {
  const sleep = async (terminals: Partial<RuntimeWorktreeTerminalSleepResult>) =>
    (await new WorkspaceSleepCoordinator(sleepRuntime(terminals)).sleep({ targets }))[0]
  expect(
    await sleep({
      stoppedPtyIds: ['pty-1'],
      postStopVerified: false,
      postStopFailure: 'terminal_worktree_sleep_still_live'
    })
  ).toMatchObject({ failure: 'terminal_worktree_sleep_still_live', terminalsStopped: true })
  expect(await sleep({ stoppedPtyIds: [], postStopVerified: true })).not.toHaveProperty(
    'terminalsStopped'
  )
})
