import { expect, it } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { hasManagedSshTwin } from './duplicate-paired-servers'

const orcadDeployment = {
  sshTargetId: 'ssh-1',
  sshTargetGeneration: 1,
  localPort: 59360,
  remotePort: 6768
}

it('counts only another SSH-managed entry with the same decoded host key as a twin', () => {
  // One key saved in two Base64 spellings: the text digests differ, the decoded-key digest does not.
  const environments = [
    publicRuntimeEnvironment({
      id: 'padded',
      hostKeyFingerprint: 'text-a',
      peerFingerprint: 'key-1',
      orcadDeployment
    }),
    publicRuntimeEnvironment({
      id: 'unpadded',
      hostKeyFingerprint: 'text-b',
      peerFingerprint: 'key-1',
      orcadDeployment
    }),
    publicRuntimeEnvironment({ id: 'solo', peerFingerprint: 'key-2', orcadDeployment }),
    publicRuntimeEnvironment({ id: 'manual', peerFingerprint: 'key-2' })
  ]

  const twins = environments.filter(({ id }) => hasManagedSshTwin(environments, id))
  expect(twins.map(({ id }) => id)).toEqual(['padded', 'unpadded'])
})
