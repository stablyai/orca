import { expect, it } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { normalizeSshTarget, sshTargetForSave } from './ssh-normalization'

it('round-trips shared config identities without exposing them as login overrides on downgrade', () => {
  const target: SshTarget = {
    id: 'ssh-box',
    source: 'ssh-config',
    label: 'box',
    configHost: 'box',
    host: 'box',
    username: 'deploy',
    port: 2200,
    inheritedIdentityFile: true,
    identityFile: '/keys/shared',
    inheritedIdentityAgent: true,
    identityAgent: '/agents/shared',
    fallbackIdentityAgent: 'none'
  }
  const saved: SshTarget = JSON.parse(JSON.stringify(sshTargetForSave(target)))
  expect(saved.identityAgent).toBe('none')
  expect(saved.identityFile).toBeUndefined()
  expect(normalizeSshTarget(saved)).toEqual(target)
  expect(normalizeSshTarget({ ...saved, identityFile: '/keys/new' }).identityFile).toBe('/keys/new')
})
