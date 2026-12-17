import { expect, it, vi } from 'vitest'
import { withCliAgentLaunchRecovery } from './agent-launch-recovery'

vi.stubEnv('ORCA_CLI_COMMAND', 'orca')

it('keeps a blank flag value in the launch recovery command', async () => {
  await expect(
    withCliAgentLaunchRecovery(Promise.reject(new Error('transport closed')), {
      operationId: 'op_1',
      rawArgs: ['agents', 'run', '--task', 'demo', '--comment', '', '--json'],
      params: {}
    })
  ).rejects.toMatchObject({
    code: 'agent_session_operation_unknown',
    data: {
      recoveryCommand: [
        'orca',
        'agents',
        'run',
        '--task',
        'demo',
        '--comment',
        '',
        '--json',
        '--retry-launch',
        'op_1'
      ]
    }
  })
})
