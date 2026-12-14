import { describe, expect, it } from 'vitest'
import type { OrcadDeploymentLink } from '../../../shared/remote-runtime/host-catalog/runtime-environment-schemas'
import { wslHostSharesLoopback } from './wsl-host-shared-loopback'

type Environment = { orcadDeployment?: OrcadDeploymentLink }

const wslHost: Environment = {
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
}
const sshHost: Environment = {
  orcadDeployment: { sshTargetId: 'ssh-1', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }
}

function shares(
  environment: Environment | Error,
  mirrored: boolean,
  platform: NodeJS.Platform = 'win32'
) {
  return wslHostSharesLoopback({
    platform,
    loadEnvironment: async () => {
      if (environment instanceof Error) {
        throw environment
      }
      return environment
    },
    mirrored: async () => mirrored
  })
}

describe('wslHostSharesLoopback', () => {
  it('shares loopback only for a WSL host here in mirrored mode', async () => {
    await expect(shares(wslHost, true)).resolves.toBe(true)
    // NAT or an unknown mode keeps forwards, even when Windows answers on the port.
    await expect(shares(wslHost, false)).resolves.toBe(false)
  })

  it('never shares a paired machine, SSH-deployed server, unknown host, or non-Windows desktop', async () => {
    await expect(shares({}, true)).resolves.toBe(false)
    await expect(shares(sshHost, true)).resolves.toBe(false)
    await expect(shares(new Error('removed'), true)).resolves.toBe(false)
    await expect(shares(wslHost, true, 'darwin')).resolves.toBe(false)
  })
})
