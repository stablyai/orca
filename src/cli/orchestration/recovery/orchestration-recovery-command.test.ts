import { expect, it } from 'vitest'
import { buildOrchestrationRecoveryCommand } from './orchestration-recovery-command'

const typed = ['orchestration', 'worker-start', '--task', 'task-1', '--account', 'Work']

it('replays a worker-start by the Claude account id it sent, not the label typed', () => {
  const command = buildOrchestrationRecoveryCommand(
    'orchestration.workerStart',
    { task: 'task-1', account: 'account-id-1' },
    'orca',
    typed
  )
  expect(command).toContain('account-id-1')
  expect(command).not.toContain('Work')
})

it('leaves the typed args alone for a worker-start that sent no account', () => {
  const command = buildOrchestrationRecoveryCommand(
    'orchestration.workerStart',
    { task: 'task-1' },
    'orca',
    typed
  )
  expect(command).toContain('Work')
})
