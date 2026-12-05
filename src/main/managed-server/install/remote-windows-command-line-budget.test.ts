import { describe, expect, it } from 'vitest'
import { powerShellScriptFileCommand } from '../../ssh/remote-exec/ssh-remote-powershell'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  windowsNodeRuntimePresentCommand,
  windowsNodeRuntimeProbeCommand
} from './orcad-remote-node-runtime-windows'
import { probeRemoteInstallCompleteCommand } from './remote-install-completeness-command'
import {
  tryCreateInstallLockCommand,
  windowsInstallLockStaleProbeCommand
} from './remote-install-lock-commands'
import { removeOwnedInstallLockCommand } from './remote-install-lock-owner-commands'
import { RELAY_INSTALL_MODEL } from './remote-install-model'
import {
  windowsRuntimeStoreInventoryCommand,
  windowsSweepStaleRuntimeStagesCommand
} from './remote-node-runtime-store-windows'

describe('Windows install commands sent inline', () => {
  // A command over the limit fails only on a real Windows host: cmd.exe refuses it.
  it('fit the line sshd hands cmd.exe under a long home folder', () => {
    const host = getRemoteHostPlatform('win32-x64')
    const base = `C:/Users/${'u'.repeat(64)}/.orca-remote`
    const lock = `${base}/relay-9.9.999+0123456789ab.lock`
    const owner = { fileName: '.owner-token', token: 'f'.repeat(32) }
    const exitedOwner = { ...owner, quietSeconds: 30, mutationLock: `${base}/state/.mutation` }
    const commands = [
      windowsInstallLockStaleProbeCommand(lock, 1200, exitedOwner),
      tryCreateInstallLockCommand(host, lock, owner),
      removeOwnedInstallLockCommand(host, lock, owner),
      windowsNodeRuntimeProbeCommand(`${base}/runtimes/node`, 'win32-x64', `${base}/stage`),
      windowsNodeRuntimePresentCommand(`${base}/runtimes/node`, true),
      windowsRuntimeStoreInventoryCommand(`${base}/runtimes`),
      windowsSweepStaleRuntimeStagesCommand(`${base}/runtimes`, 60, 'swept'),
      probeRemoteInstallCompleteCommand(
        host,
        `${base}/relay-9.9.999`,
        RELAY_INSTALL_MODEL.requiredArtifacts(host)
      ),
      powerShellScriptFileCommand(`${base}/orca-script-${'0'.repeat(36)}.txt`)
    ]
    expect(Math.max(...commands.map((command) => command.length))).toBeLessThanOrEqual(8_000)
  })
})
