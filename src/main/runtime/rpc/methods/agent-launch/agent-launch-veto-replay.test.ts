import { describe, expect, it } from 'vitest'
import { classifyAgentLaunchReplayRefusal } from '../../../../../shared/agent-launch/contracts/agent-launch-replay-refusal'
import { trackTerminalSpawnDispatch } from '../../../../agent-launch/agent-launch-not-started'
import { PluginHookDeniedError } from '../../../../plugins/hooks/plugin-hook-dispatch'
import { mapDispatcherError } from '../../responses/dispatcher-error-response'
import {
  agentLaunchFailureMessage,
  launchFailureWithoutEffectsCode
} from './agent-launch-failure-code'
import { agentLaunchRefusalError } from './agent-launch-execution-outcome'

const request = { id: 'r1', authToken: 't', method: 'agent.launchReplay', params: {} }
const meta = { runtimeId: 'rt' }

describe('agent.launch.before veto on the replay-safe launch path', () => {
  it('is a definite refusal for an existing workspace, first time and on replay', () => {
    const veto = new PluginHookDeniedError('agent.launch.before', 'acme.guard', 'no agents here')
    // terminal-create marks the spawn dispatched before the PTY host runs the hook.
    const spawn = trackTerminalSpawnDispatch()
    spawn.onPtySpawnDispatched()

    const code = launchFailureWithoutEffectsCode(veto, 'existing', spawn)
    expect(code).toBe('denied_by_plugin')
    expect(launchFailureWithoutEffectsCode(veto, 'create-worktree', spawn)).toBeNull()

    const first = mapDispatcherError(request, meta, veto)
    expect(first.ok).toBe(false)
    const firstError = !first.ok ? first.error : null
    expect(firstError?.code).toBe('denied_by_plugin')
    expect(firstError?.message).toContain('no agents here')

    const said = agentLaunchFailureMessage(veto, 'existing')
    const replay = mapDispatcherError(
      request,
      meta,
      agentLaunchRefusalError({ code: code!, message: said!, said })
    )
    const replayError = !replay.ok ? replay.error : null
    expect(replayError?.code).toBe('denied_by_plugin')
    expect(replayError?.message).toBe(
      'agent.launch.before denied by plugin acme.guard: no agents here'
    )
    expect(replayError?.data).toEqual(firstError?.data)
    expect(replayError?.data).toEqual({
      event: 'agent.launch.before',
      pluginKey: 'acme.guard',
      reason: 'no agents here'
    })
    expect(classifyAgentLaunchReplayRefusal(replayError!, true)).toBe('failed')
  })
})
