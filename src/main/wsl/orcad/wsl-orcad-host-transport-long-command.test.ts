import { spawn as spawnChild } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { MAX_COMMAND_LINE_CHARS } from '#shared/shell/launch/windows-command-line-budget'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import { openWslSetUpStopFence } from './wsl-orcad-set-up-stop-fence'

// A stop note's proof: the list read past it no longer names the distro (a terminate).
vi.mock('./wsl-orcad-background-death-check', () => ({
  confirmWslDistroRunsPastDeath: async () => 'stopped'
}))

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

// Stands in for wsl.exe: runs the guest argv after --exec with the local sh.
function transportRecordingCommandLines(lines: string[][], commandLoops = false) {
  const spawn: PipedProcessSpawner = (spec) => {
    const args = [...(spec.args ?? [])]
    lines.push(args)
    const guest = args.slice(args.indexOf('--exec') + 1)
    return spawnChild(guest[0], guest.slice(1), { stdio: 'pipe' })
  }
  return createWslOrcadHostTransport({
    target: { kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' },
    spawn,
    user: null,
    // Off the loop by default, as after a cold distro outlives the loop self-test.
    commandLoops
  })
}

describeOnPosix('WSL host transport commands past the Windows command-line limit', () => {
  it('runs a closed-stdin command longer than the limit by sending it on stdin', async () => {
    const lines: string[][] = []
    const transport = transportRecordingCommandLines(lines)
    const payload = 'a"\\'.repeat(MAX_COMMAND_LINE_CHARS / 3 + 1)
    const command = `x='${payload}'; printf '%s %s' "\${#x}" "$(cat | wc -c | tr -d ' ')"`
    try {
      const output = await execCommand(transport, command, { compressCommand: false })
      // The guest command sees all of its script and an empty stdin.
      expect(output.trim()).toBe(`${payload.length} 0`)
      expect(lines).toHaveLength(1)
      expect(lines[0].join(' ').length).toBeLessThan(1_000)
    } finally {
      transport.dispose()
    }
  })

  it('reports the exit of a wsl.exe that ends without reading its payload, not EPIPE', async () => {
    const spawn: PipedProcessSpawner = () =>
      spawnChild(
        process.execPath,
        ['-e', 'process.stderr.write("wsl failed to start"); process.exit(3)'],
        { stdio: 'pipe' }
      )
    const transport = createWslOrcadHostTransport({
      target: { kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' },
      spawn,
      user: null,
      commandLoops: false
    })
    try {
      // Far past the pipe buffer, so the write is still pending when wsl.exe exits.
      const command = `x='${'a'.repeat(120_000)}'; true`
      await expect(execCommand(transport, command, { compressCommand: false })).rejects.toThrow(
        /exit 3\b[\s\S]*wsl failed to start/u
      )
    } finally {
      transport.dispose()
    }
  })
})

describeOnPosix('WSL host transport command that hangs in the reused shell', () => {
  it('is not sent again when it may change something', async () => {
    const lines: string[][] = []
    const transport = transportRecordingCommandLines(lines, true)
    try {
      await expect(execCommand(transport, 'sleep 5', { timeoutMs: 200 })).rejects.toThrow(
        'timed out'
      )
      expect(lines).toHaveLength(1)
    } finally {
      transport.dispose()
    }
  })

  // No list of running distros outside Windows, so every distro reads as stopped here.
  it.each(['before its fence', 'as its first command'])(
    'does not start a stopped distro for the second try of a set-up the user clicked: %s',
    async (when) => {
      const lines: string[][] = []
      const transport = transportRecordingCommandLines(lines, true)
      const fence =
        when === 'as its first command'
          ? openWslSetUpStopFence('Ubuntu', transport, undefined)
          : undefined
      try {
        await expect(
          execCommand(transport, 'sleep 5', { timeoutMs: 200, readOnly: true })
        ).rejects.toThrow('stopped while Orca was setting it up')
        expect(lines).toHaveLength(1)
      } finally {
        fence?.dispose()
        transport.dispose()
      }
    }
  )

  it('does not start a distro that stopped meanwhile to ask a read again', async () => {
    const lines: string[][] = []
    const transport = transportRecordingCommandLines(lines, true)
    let stopped = false
    transport.gateSpawns(
      () => {},
      async () => {
        if (stopped) {
          throw new Error('distro stopped')
        }
        stopped = true
      }
    )
    try {
      await expect(
        execCommand(transport, 'sleep 5', { timeoutMs: 200, readOnly: true })
      ).rejects.toThrow('distro stopped')
      expect(lines).toHaveLength(1)
    } finally {
      transport.dispose()
    }
  })
})
