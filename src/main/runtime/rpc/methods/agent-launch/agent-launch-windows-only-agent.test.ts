import { expect, it } from 'vitest'
import { trackTerminalSpawnDispatch } from '../../../../agent-launch/agent-launch-not-started'
import { refuseStepLaunch } from '../../../../preflight/agent-launch-refusal'
import { WslHostWindowsOnlyAgentError } from '../../../terminal/launch/wsl-host-agent-terminal-launch'
import { mapRuntimeError } from '../../responses/rpc-response'
import type { HostLaunchContext } from './agent-launch-host-context'
import {
  AgentLaunchExecutionError,
  agentLaunchReplayAnswer
} from './agent-launch-execution-outcome'
import { launchFailureWithoutEffectsCode } from './agent-launch-failure-code'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'

it('answers a launch into a workspace refused for a Windows-only agent with its reason', async () => {
  const runtime = {
    callerTabLists: { holderOf: async () => null },
    createTerminal: async () => {
      throw new WslHostWindowsOnlyAgentError('claude is installed only on Windows')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch refused before its spawn reads only these.
  const context = { runtime } as unknown as HostLaunchContext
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

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: definite refusal answers read no runtime fields.
const replayContext = {} as HostLaunchContext
const stepRefusalReason = 'the resolved executable failed Step Code identity verification'

function stepRefusal(): Error {
  try {
    refuseStepLaunch(stepRefusalReason)
  } catch (error) {
    if (error instanceof Error) {
      return error
    }
    throw error
  }
  throw new Error('refuseStepLaunch did not throw')
}

it('answers a dispatched typed Step refusal in an existing workspace as agent_unconfigured', () => {
  const spawn = trackTerminalSpawnDispatch()
  spawn.onPtySpawnDispatched()
  const refused = stepRefusal()
  const code = launchFailureWithoutEffectsCode(refused, 'existing', spawn)
  const answer = agentLaunchReplayAnswer(
    new AgentLaunchExecutionError(refused, code),
    replayContext
  )

  expect(code).toBe('agent_unconfigured')
  expect(mapRuntimeError('1', { runtimeId: 'host' }, answer)).toMatchObject({
    error: {
      code: 'agent_unconfigured',
      message:
        'Refusing to launch Step Code: the resolved executable failed Step Code identity verification. Check the Step Code command and installation in Settings → Agents, then try again.'
    }
  })
})

it('keeps same-message exceptions and workspace-creating Step refusals uncertain', () => {
  const spawn = trackTerminalSpawnDispatch()
  spawn.onPtySpawnDispatched()
  const refused = stepRefusal()
  const sameMessage = new Error(refused.message)

  expect(launchFailureWithoutEffectsCode(sameMessage, 'existing', spawn)).toBeNull()
  for (const targetKind of ['create-worktree', 'create-folder-workspace'] as const) {
    expect(launchFailureWithoutEffectsCode(refused, targetKind, spawn)).toBeNull()
  }
})
