import { describe, expect, it } from 'vitest'
import { powerShellScriptFileCommand } from '../../ssh/remote-exec/ssh-remote-powershell'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  windowsNodeRuntimePresentCommand,
  windowsNodeRuntimeProbeCommand
} from './topod-remote-node-runtime-windows'
import { probeRemoteInstallCompleteCommands } from './remote-install-completeness-command'
import {
  tryCreateInstallLockCommand,
  windowsInstallLockStaleProbeCommand
} from './remote-install-lock-commands'
import { removeOwnedInstallLockCommand } from './remote-install-lock-owner-commands'
import {
  TOPOD_INSTALL_MODEL,
  TOPOD_STANDALONE_INSTALL_MODEL,
  RELAY_INSTALL_MODEL
} from './remote-install-model'
import {
  windowsRuntimeStoreInventoryCommand,
  windowsSweepStaleRuntimeStagesCommand
} from './remote-node-runtime-store-windows'

describe('Windows install commands sent inline', () => {
  // A command over the limit fails only on a real Windows host: cmd.exe refuses it.
  it('fit the line sshd hands cmd.exe under a long home folder', () => {
    const host = getRemoteHostPlatform('win32-x64')
    const base = `C:/Users/${'u'.repeat(64)}/.topo-remote`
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
      ...probeRemoteInstallCompleteCommands(host, `${base}/relay-9.9.999`, [
        ...RELAY_INSTALL_MODEL.requiredArtifacts(host),
        RELAY_INSTALL_MODEL.installCompleteFilename
      ]),
      ...probeRemoteInstallCompleteCommands(host, `${base}/topod-0.1.0+0123456789ab`, [
        ...TOPOD_INSTALL_MODEL.requiredArtifacts(host),
        TOPOD_INSTALL_MODEL.installCompleteFilename
      ]),
      ...probeRemoteInstallCompleteCommands(host, `${base}/topod-0.1.0+0123456789ab`, [
        ...TOPOD_STANDALONE_INSTALL_MODEL.requiredArtifacts(host),
        TOPOD_STANDALONE_INSTALL_MODEL.installCompleteFilename
      ]),
      // Pre-lock reuse adds a cleanup-claim check to every batch.
      ...probeRemoteInstallCompleteCommands(
        host,
        `${base}/topod-0.1.0+0123456789ab`,
        [
          ...TOPOD_INSTALL_MODEL.requiredArtifacts(host),
          TOPOD_INSTALL_MODEL.installCompleteFilename
        ],
        false,
        `${base}/topod-0.1.0+0123456789ab.gc-claim`
      ),
      powerShellScriptFileCommand(`${base}/topo-script-${'0'.repeat(36)}.txt`)
    ]
    expect(Math.max(...commands.map((command) => command.length))).toBeLessThanOrEqual(8_000)
  })

  it('checks the cleanup claim in every Windows completeness batch', () => {
    const host = getRemoteHostPlatform('win32-x64')
    const slot = `C:/Users/${'u'.repeat(64)}/.topo-remote/topod-0.1.0+0123456789ab`
    const files = [
      ...TOPOD_INSTALL_MODEL.requiredArtifacts(host),
      TOPOD_INSTALL_MODEL.installCompleteFilename
    ]
    const claimed = probeRemoteInstallCompleteCommands(host, slot, files, false, `${slot}.gc-claim`)
    expect(claimed.length).toBeGreaterThan(0)
    for (const command of claimed) {
      const encoded = command.split(' -EncodedCommand ')[1] ?? ''
      const script = Buffer.from(encoded, 'base64').toString('utf16le')
      expect(script).toContain(`Test-Path -LiteralPath '${slot}.gc-claim'`)
      expect(script).toContain("'CLAIMED'")
      expect(command.length).toBeLessThanOrEqual(8_000)
    }
  })
})
