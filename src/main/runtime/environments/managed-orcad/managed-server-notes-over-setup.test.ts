import { afterEach, beforeEach, expect, it } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import {
  getManagedOrcadStartListener,
  setManagedOrcadStartListener
} from '../../../managed-server/lifecycle/orcad-managed-start-listener'
import {
  clearSshHostServerStatus,
  getSshHostServerStatus,
  setSshHostServerStatus
} from '../../../ssh/host-server/ssh-host-server-status'
import { hostWriteBlockOf } from '../../../managed-server/lifecycle/orcad-host-write-block'
import { sshCommandExitError } from '../../../ssh/remote-exec/remote-exec-command'
import { settleAutomationLeftDisabled } from './automations-left-disabled-note'
import { noteAutomationsLeftDisabled } from './managed-server-notes-over-setup'
import {
  installManagedOrcadStartStatus,
  publishRestoreUpdate
} from './runtime-environment-managed-tunnel'

const target: SshTarget = { id: 'box', label: 'box', host: 'box', port: 22, username: 'u' }
const moveNotes = {
  linked: [{ path: '/srv/app', automations: 1 }],
  automationsLeftDisabled: ['nightly']
}
const serving = { state: 'unverifiable' as const, detail: 'no answer' }

beforeEach(() => {
  setSshHostServerStatus('box', {
    kind: 'managed',
    environmentId: 'env',
    ...moveNotes,
    serving,
    launchSessionEnded: true
  })
})
afterEach(() => {
  setManagedOrcadStartListener(null)
  clearSshHostServerStatus('box')
})

it('keeps what the last move told the user over an update, and nothing the update settles', () => {
  publishRestoreUpdate(target, 'env', 'updating', undefined, false)
  expect(getSshHostServerStatus('box')).toEqual({ kind: 'setting-up', phase: 'updating' })
  publishRestoreUpdate(target, 'env', 'settled', undefined, false)
  expect(getSshHostServerStatus('box')).toEqual({
    kind: 'managed',
    environmentId: 'env',
    ...moveNotes
  })
})

it.each([
  ['stays while the server does not answer', false, { serving }],
  ['goes once it answered', true, {}]
])('without an update, the note that the server is silent %s', (_, answered, expected) => {
  publishRestoreUpdate(target, 'env', 'settled', { state: 'deferred' }, answered)
  expect(getSshHostServerStatus('box')).toEqual({
    kind: 'managed',
    environmentId: 'env',
    ...moveNotes,
    update: { state: 'deferred' },
    launchSessionEnded: true,
    ...expected
  })
})

it('keeps what the last move told the user over a start of the same server only', () => {
  installManagedOrcadStartStatus()
  const listener = getManagedOrcadStartListener()
  listener?.starting(target)
  listener?.settled(target, 'env', serving)
  const settled = { kind: 'managed', environmentId: 'env', ...moveNotes, serving }
  expect(getSshHostServerStatus('box')).toEqual(settled)

  listener?.starting(target)
  listener?.settled(target, 'new-env', serving)
  expect(getSshHostServerStatus('box')).toEqual({
    kind: 'managed',
    environmentId: 'new-env',
    serving
  })
})

it('keeps saying that there is no server while its start is tried again', () => {
  installManagedOrcadStartStatus()
  const listener = getManagedOrcadStartListener()
  const notStarted = { ...serving, notStarted: true as const }
  listener?.settled(target, 'env', notStarted)
  listener?.starting(target)
  expect(getSshHostServerStatus('box')).toMatchObject({ kind: 'managed', serving: notStarted })
  listener?.settled(target, 'env', { state: 'started', boundPort: 1 })
  expect(getSshHostServerStatus('box')).toEqual({
    kind: 'managed',
    environmentId: 'env',
    ...moveNotes
  })
})

it.each([
  ['cat: /srv/.runtime-node: Permission denied', null],
  ["cat: can't open '/srv/.runtime-node': Permission denied", null],
  ['sh: 1: cannot create /srv/.install-lock.owner-1: Permission denied', 'no-write']
])('takes only a refused write for missing write access: %s', (output, block) => {
  expect(hostWriteBlockOf(sshCommandExitError('start', 78, '', output))).toBe(block)
})

it('names an automation the server refuses during an update once that is over', () => {
  publishRestoreUpdate(target, 'env', 'updating', undefined, false)
  expect(noteAutomationsLeftDisabled('box', 'env', ['weekly'])).toBeNull()
  publishRestoreUpdate(target, 'env', 'settled', undefined, false)
  expect(getSshHostServerStatus('box')).toMatchObject({
    linked: moveNotes.linked,
    automationsLeftDisabled: ['nightly', 'weekly']
  })
})

it('does not restore the warning for an automation deleted during an update', () => {
  const environment = {
    id: 'env',
    orcadDeployment: { sshTargetId: 'box', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }
  }
  publishRestoreUpdate(target, 'env', 'updating', undefined, true)
  settleAutomationLeftDisabled(environment, 'automation.delete', { id: 'nightly' })
  publishRestoreUpdate(target, 'env', 'settled', undefined, true)

  expect(getSshHostServerStatus('box')).toEqual({
    kind: 'managed',
    environmentId: 'env',
    linked: [{ path: '/srv/app', automations: 1 }]
  })
})

it('does not list again an automation turned on after a newer status replaced "updating"', () => {
  publishRestoreUpdate(target, 'env', 'updating', undefined, false)
  setSshHostServerStatus('box', { kind: 'managed', environmentId: 'env' })
  publishRestoreUpdate(target, 'env', 'settled', undefined, false)
  expect(getSshHostServerStatus('box')).toEqual({ kind: 'managed', environmentId: 'env' })
})
