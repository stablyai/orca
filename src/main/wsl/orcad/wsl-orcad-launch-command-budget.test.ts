// The managed orcad launch must fit on wsl.exe's command line, even with long home paths and no decoder on the guest.
import { spawn as spawnChild, spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { MAX_COMMAND_LINE_CHARS } from '../../../shared/shell/launch/windows-command-line-budget'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { orcadLaunchCommand } from '../../managed-server/install/orcad-remote-launch'
import { createWslOrcadHostTransport, WSL_STDIN_COMMAND_SCRIPT } from './wsl-orcad-host-transport'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

/** The issue's layout, under `home`, behind the activation fence check every recovery launch carries. */
function fencedLaunch(home: string): string {
  const remote = `${home}/.orca-remote`
  const fence =
    `[ "$(cat '${remote}/.orcad-activation-transaction/.install-lock/.orca-fence-owner' 2>/dev/null)" = ` +
    "'a7aa5ed6-78f6-4b62-9ee5-e008ee6c6bd0' ] || { echo __ORCAD_FENCE_LOST__; exit 75; }; "
  return (
    fence +
    orcadLaunchCommand(
      getRemoteHostPlatform('linux-x64'),
      {
        remoteInstallDir: `${remote}/orcad-0.1.0+ea1249cfa85c`,
        nodePath: `${remote}/node/bin/node`,
        fullVersion: '0.1.0+ea1249cfa85c',
        userDataDir: `${home}/.orca`,
        bindHost: '127.0.0.1',
        port: 47821,
        activationRoot: `${remote}/.orcad-activation-transaction`
      },
      'setsid',
      [['ORCA_WSL_ORCAD_HOST', '1']]
    )
  )
}

const LONG_HOME = `/home/${'u'.repeat(64)}`

describeOnPosix('managed orcad WSL launch command size', () => {
  it('keeps 500 characters of headroom on the raw command for the issue paths', () => {
    expect(fencedLaunch('/home/someuser').length).toBeLessThanOrEqual(MAX_COMMAND_LINE_CHARS - 500)
  })

  it('compacts every shell name, but leaves a host path that itself spells one verbatim', () => {
    expect(fencedLaunch('/home/someuser').match(/(?<![/.])\borcad_[a-z0-9_]+/gu)).toBeNull()
    const odd = fencedLaunch('/home/my-orcad_x')
    expect(odd).toContain("'/home/my-orcad_x/.orca-remote/orcad-0.1.0+ea1249cfa85c'")
    expect(spawnSync('/bin/sh', ['-n', '-c', odd]).status).toBe(0)
  })
})

describeOnPosix('managed orcad WSL launch command through the host transport', () => {
  // Off the command loop (cold boot, all loops busy) the script goes on argv when it fits, else on stdin.
  // The fixture's argv ids and quoting stand in for wsl.exe's; the budget counts Windows escapes.
  it.each([
    ['the issue paths, on the wsl.exe command line', '/home/someuser', 'argv'],
    ['a 64-character user name, on the wsl.exe command line', LONG_HOME, 'argv'],
    ['a much longer home, on argv or stdin', `${LONG_HOME}/${'nested-'.repeat(40)}x`, 'either']
  ])('parses and starts for %s', async (_case, home, via) => {
    const lines: string[][] = []
    // Stands in for wsl.exe: runs the guest argv after --exec with the local sh.
    const spawn: PipedProcessSpawner = (spec) => {
      const args = [...(spec.args ?? [])]
      lines.push(args)
      const guest = args.slice(args.indexOf('--exec') + 1)
      return spawnChild(guest[0], guest.slice(1), { stdio: 'pipe' })
    }
    const transport = createWslOrcadHostTransport({
      target: { kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' },
      spawn,
      user: null,
      commandLoops: false
    })
    try {
      // sh parses the whole one-line script before running it, so `exit` proves it is well formed without launching.
      const output = await execCommand(transport, `printf started; exit 0; ${fencedLaunch(home)}`)
      expect(output).toBe('started')
      expect(lines).toHaveLength(1)
      if (via === 'argv') {
        expect(lines[0]).not.toContain(WSL_STDIN_COMMAND_SCRIPT)
      }
    } finally {
      transport.dispose()
    }
  })
})
