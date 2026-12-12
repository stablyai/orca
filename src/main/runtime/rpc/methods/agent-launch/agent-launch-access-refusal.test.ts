import { expect, it } from 'vitest'
import { ProjectAgentAccessError } from '../../../../agent-launch/access/project-agent-access-error'
import { trackTerminalSpawnDispatch } from '../../../../agent-launch/agent-launch-not-started'
import { launchFailureWithoutEffectsCode } from './agent-launch-failure-code'
import {
  AgentLaunchExecutionError,
  agentLaunchReplayAnswer
} from './agent-launch-execution-outcome'
import type { RpcContext } from '../../core'

it('retains a definitive account denial after workspace creation without claiming the attempt had no effects', () => {
  const denied = new ProjectAgentAccessError('Account is not allowed')
  const noEffects = launchFailureWithoutEffectsCode(
    denied,
    'create-worktree',
    trackTerminalSpawnDispatch()
  )
  expect(noEffects).toBeNull()
  const outcome = new AgentLaunchExecutionError(denied, noEffects, denied.code)
  expect(outcome.failedWithoutEffects).toBe(false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this access-refusal branch uses no caller fields.
  expect(agentLaunchReplayAnswer(outcome, {} as RpcContext)).toMatchObject({
    code: 'project_agent_access_denied',
    message: 'Account is not allowed'
  })
})
