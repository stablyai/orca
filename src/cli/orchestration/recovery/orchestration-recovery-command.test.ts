import { expect, it } from 'vitest'
import { buildOrchestrationRecoveryCommand } from './orchestration-recovery-command'

const typed = ['orchestration', 'worker-start', '--task', 'task-1', '--account', 'Work']

it('replays a worker-start by the Claude account id it sent, not the label typed', () => {
  const command =
    buildOrchestrationRecoveryCommand(
      'orchestration.workerStart',
      { task: 'task-1', account: 'account-id-1' },
      'orca',
      typed
    ) ?? ''
  // The id comes last, and the parser keeps an option's last value.
  expect(command).toContain('--account=account-id-1')
  expect(command.indexOf('--account=account-id-1')).toBeGreaterThan(command.lastIndexOf('Work'))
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

it('keeps the account id when a bare --retry-request before a typed --account= is stripped', () => {
  const retried = [
    'orchestration',
    'worker-start',
    '--task',
    'task-1',
    '--retry-request',
    '--account=Work',
    '--retry-request=orca_req_placeholder'
  ]
  const command = buildOrchestrationRecoveryCommand(
    'orchestration.workerStart',
    { task: 'task-1', account: 'account-id-1' },
    'orca',
    retried
  )
  expect(command).toContain('--account=account-id-1')
})
