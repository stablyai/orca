import { launchAgentOnHost } from './agent-launch'
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'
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

it('returns a typed pre-launch refusal for a missing agent copy', async () => {
  const context = contextOf({
    parts: {
      host: { requireStore: () => ({ getSettings: () => ({ agentCopies: [] }) }) },
      catalog: { showTerminalWorkspaceLaunchScope: async () => ({ id: 'repo::wt' }) }
    }
  })
  const failure = await resolveUnlaunchedIntent(
    {
      target: { kind: 'existing', worktree: 'repo::wt' },
      agent: 'claude',
      sessionOptions: { agentCopy: 'claude.nope' }
    },
    context.runtime,
    null
  ).catch((error: unknown) => error)
  expect(mapRuntimeError('1', { runtimeId: 'host' }, failure)).toMatchObject({
    error: { code: 'agent_unconfigured', message: 'Unknown agent copy "claude.nope".' }
  })
})

it.each([
  { kind: 'existing' as const, worktree: 'repo::wt' },
  { kind: 'create-worktree' as const, create: { repo: 'repo', name: 'new' } }
])('refuses a turned-off copy before a tab or operation is created for $kind', async (target) => {
  const settings = { agentCopies: [{ id: 'claude.off', name: 'Off', disabled: true }] }
  const context = contextOf({
    parts: {
      host: {
        requireStore: () => ({ getSettings: () => settings }),
        openedAgentSessionRecordStore: () => null,
        openAgentSessionRecordStore: async () => ({ getOperationRow: () => null })
      }
    }
  })
  const failure = await launchAgentOnHost(
    {
      target,
      agent: 'claude',
      operationId: `${Date.now()}-0123456789abcdef0123456789abcdef`,
      sessionOptions: { agentCopy: 'claude.off' }
    },
    { ...context, caller: { kind: 'desktop' } }
  ).catch((error: unknown) => error)
  expect(mapRuntimeError('1', { runtimeId: 'host' }, failure)).toMatchObject({
    error: { code: 'agent_unconfigured', message: 'This agent copy is turned off.' }
  })
})
