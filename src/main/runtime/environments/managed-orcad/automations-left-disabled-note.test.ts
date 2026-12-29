import { expect, it } from 'vitest'
import {
  getSshHostServerStatus,
  setSshHostServerStatus
} from '../../../ssh/host-server/ssh-host-server-status'
import { settleAutomationLeftDisabled } from './automations-left-disabled-note'

it('drops the note once the automations the move left off are turned on or deleted', () => {
  const environment = {
    id: 'env',
    orcadDeployment: { sshTargetId: 'box', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }
  }
  const managed = { kind: 'managed' as const, environmentId: 'env' }
  setSshHostServerStatus('box', { ...managed, automationsLeftDisabled: ['nightly', 'weekly'] })

  settleAutomationLeftDisabled(environment, 'automation.update', {
    id: 'nightly',
    updates: { name: 'Renamed' }
  })
  settleAutomationLeftDisabled(environment, 'automation.update', {
    id: 'other',
    updates: { enabled: true }
  })
  settleAutomationLeftDisabled(environment, 'automation.update', {
    id: 'nightly',
    updates: { enabled: false }
  })
  settleAutomationLeftDisabled({ ...environment, id: 'earlier-env' }, 'automation.delete', {
    id: 'nightly'
  })
  expect(getSshHostServerStatus('box')).toEqual({
    ...managed,
    automationsLeftDisabled: ['nightly', 'weekly']
  })

  settleAutomationLeftDisabled(environment, 'automation.update', {
    id: 'nightly',
    updates: { enabled: true }
  })
  expect(getSshHostServerStatus('box')).toEqual({ ...managed, automationsLeftDisabled: ['weekly'] })

  settleAutomationLeftDisabled(environment, 'automation.delete', { id: 'weekly' })
  expect(getSshHostServerStatus('box')).toEqual(managed)
})
