import { expect, it, vi } from 'vitest'
import { trackTerminalSpawnDispatch } from '../../../agent-launch/agent-launch-not-started'
import {
  AgentLaunchExecutionError,
  agentLaunchReplayAnswer
} from '../../rpc/methods/agent-launch/agent-launch-execution-outcome'
import { launchFailureWithoutEffectsCode } from '../../rpc/methods/agent-launch/agent-launch-failure-code'
import { mapRuntimeError } from '../../rpc/responses/rpc-response'
import { WslHostWindowsOnlyAgentError } from '../../terminal/launch/wsl-host-agent-terminal-launch'
import { ManagedWorktreeCreation } from './managed-worktree-creation'

it('answers a create refused for a Windows-only agent with its reason, not an unknown launch', async () => {
  const forAgent = vi
    .fn()
    .mockRejectedValue(new WslHostWindowsOnlyAgentError('claude is installed only on Windows'))
  const host = {
    requireStore: () => ({ getSettings: () => ({}), getRepos: () => [] }),
    resolveRepo: async () => ({ id: 'repo', path: '/home/dev/app' }),
    getLifecycle: () => null
  }
  const creation = new ManagedWorktreeCreation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create refused before its workspace reads only these.
    ...([host, { forAgent }] as unknown as ConstructorParameters<typeof ManagedWorktreeCreation>)
  )
  const refused = await creation
    .create({ repoSelector: 'repo', name: 'app', startupAgent: 'claude' })
    .catch((error: unknown) => error)
  const code = launchFailureWithoutEffectsCode(
    refused,
    'create-worktree',
    trackTerminalSpawnDispatch()
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a closed tab's answer reads the context.
  const context = {} as never
  const answer = agentLaunchReplayAnswer(new AgentLaunchExecutionError(refused, code), context)

  expect(mapRuntimeError('1', { runtimeId: 'host' }, answer)).toMatchObject({
    error: { code: 'agent_unconfigured', message: 'claude is installed only on Windows' }
  })
})
