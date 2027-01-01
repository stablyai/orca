import { expect, it } from 'vitest'
import {
  trackTerminalSpawnDispatch,
  trackWorktreeCreateRefusal
} from '../../../../agent-launch/agent-launch-not-started'
import type { RuntimeManagedWorktreeCreateArgs } from '../../../workspaces/creation/runtime-managed-worktree-create-types'
import { WslHostWindowsOnlyAgentError } from '../../../terminal/launch/wsl-host-agent-terminal-launch'
import { mapDispatcherError } from '../../responses/dispatcher-error-response'
import { mapRuntimeError } from '../../responses/rpc-response'
import type { HostLaunchContext } from './agent-launch-host-context'
import {
  AgentLaunchExecutionError,
  agentLaunchReplayAnswer
} from './agent-launch-execution-outcome'
import type { RpcFailure } from '../../core'
import {
  agentLaunchFailureMessage,
  launchFailureWithoutEffectsCode
} from './agent-launch-failure-code'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from './agent-launch-worktree-creation'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'

function contextOf<T>(runtime: T): HostLaunchContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch refused before its spawn reads only the runtime each test gives.
  return { runtime } as unknown as HostLaunchContext
}

it('answers a launch into a workspace refused for a Windows-only agent with its reason', async () => {
  const runtime = {
    parts: {
      tabs: { callerTabLists: { holderOf: async () => null } },
      launches: {
        createTerminal: async () => {
          throw new WslHostWindowsOnlyAgentError('claude is installed only on Windows')
        }
      }
    }
  }
  const context = contextOf(runtime)
  const spawn = trackTerminalSpawnDispatch()
  const surfaces = agentLaunchSurfaceFactory(context, undefined, undefined, false, spawn)
  const refused = await surfaces
    .createTerminalAgent({ worktreeId: 'repo::/home/dev/app', agent: 'claude' })
    .catch((error: unknown) => error)
  const code = launchFailureWithoutEffectsCode(refused, 'existing', spawn)
  const answer = agentLaunchReplayAnswer(new AgentLaunchExecutionError(refused, code), context)

  expect(mapRuntimeError('1', { runtimeId: 'host' }, answer)).toMatchObject({
    error: { code: 'agent_unconfigured', message: 'claude is installed only on Windows' }
  })
})

const badBase = { code: 'runtime_error', message: 'fatal: invalid reference: orign/main' }

it.each<
  [
    string,
    ('onUnregisteredCheckoutLeft' | 'onUnregisteredBranchLeft' | 'onWorkspaceCreated')[],
    Partial<RpcFailure['error']>
  ]
>([
  ['nothing exists', [], { ...badBase, data: { effectsApplied: false } }],
  [
    'a checkout was left behind',
    ['onUnregisteredCheckoutLeft'],
    { message: 'agent_session_operation_unknown' }
  ],
  [
    'only a branch was left behind',
    ['onUnregisteredBranchLeft'],
    { message: 'agent_session_operation_unknown' }
  ],
  [
    'the workspace was created',
    ['onWorkspaceCreated'],
    { message: 'agent_session_operation_unknown' }
  ]
])('answers a failed worktree create when %s', async (_case, reported, expected) => {
  const runtime = {
    showRepo: async () => ({ id: 'repo', path: '/home/dev/app', kind: 'git' }),
    parts: {
      commands: { automations: {} },
      workspaceCreation: {
        createManagedWorktree: async (args: RuntimeManagedWorktreeCreateArgs) => {
          for (const report of reported) {
            args[report]?.('repo::/home/dev/x')
          }
          throw new Error(badBase.message)
        }
      }
    }
  }
  const context = contextOf(runtime)
  const refusal = trackWorktreeCreateRefusal()
  const failed = await agentLaunchWorkspaceFactory(context, 'claude', refusal)
    .createWorktree({ create: { repo: 'id:repo', name: 'x' }, startupAgent: 'claude' })
    .catch((error: unknown) => error)
  const code = launchFailureWithoutEffectsCode(
    failed,
    'create-worktree',
    trackTerminalSpawnDispatch(),
    refusal
  )
  const answer = agentLaunchReplayAnswer(new AgentLaunchExecutionError(failed, code), context)
  const request = { id: '1', authToken: 't', method: 'agent.launchReplay' }

  expect(mapDispatcherError(request, { runtimeId: 'host' }, answer)).toMatchObject({
    error: expected
  })
})

it('preserves the partial worktree id when Git times out during an agent launch', async () => {
  const runtime = {
    showRepo: async () => ({ id: 'repo', path: '/home/dev/app', kind: 'git' }),
    parts: {
      commands: { automations: {} },
      workspaceCreation: {
        createManagedWorktree: async (args: RuntimeManagedWorktreeCreateArgs) => {
          args.onUnregisteredCheckoutLeft?.('repo::/home/dev/slow')
          throw new GitCommandTimeoutError(180_000)
        }
      }
    }
  }
  const context = contextOf(runtime)
  const failed = await agentLaunchWorkspaceFactory(context, 'claude')
    .createWorktree({ create: { repo: 'id:repo', name: 'slow' }, startupAgent: 'claude' })
    .catch((error: unknown) => error)
  const request = { id: '1', authToken: 't', method: 'agent.launch' }

  expect(
    mapDispatcherError(request, { runtimeId: 'host' }, new AgentLaunchExecutionError(failed, null))
  ).toMatchObject({
    error: {
      code: 'worktree_create_partial',
      data: {
        reason: 'git_timeout',
        worktreeId: 'repo::/home/dev/slow',
        timeoutMs: 180_000
      }
    }
  })
})

it('records a hook failure bounded and without terminal controls', () => {
  const error = new Error(
    `\u001b[31mhook failed\u001b[0m\u0007\r\nrun \u001b]0;title\u0007lint\u202e${'x'.repeat(9000)}`
  )
  const refusal = trackWorktreeCreateRefusal()
  expect(() => refusal.rethrow(error)).toThrow(error)

  const code = launchFailureWithoutEffectsCode(
    error,
    'create-worktree',
    trackTerminalSpawnDispatch(),
    refusal
  )
  expect(code).toMatch(/^hook failed\nrun lintx+$/)
  expect(code?.length).toBeLessThanOrEqual(128)
  const message = agentLaunchFailureMessage(error, 'create-worktree')
  expect(message).toMatch(/^hook failed\nrun lintx+$/)
  expect(message?.length).toBeLessThanOrEqual(4224)
})
