import { spawn as spawnChild } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { MAX_COMMAND_LINE_CHARS } from '../../../shared/shell/launch/windows-command-line-budget'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

// Stands in for wsl.exe: runs the guest argv after --exec with the local sh.
function transportRecordingCommandLines(lines: string[][]) {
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
    // Off the loop, as after a cold distro outlives the loop self-test.
    commandLoops: false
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

  it('keeps short closed-stdin commands on argv', async () => {
    const lines: string[][] = []
    const transport = transportRecordingCommandLines(lines)
    try {
      expect((await execCommand(transport, 'echo short')).trim()).toBe('short')
      expect(lines[0].at(-1)).toContain('echo short')
    } finally {
      transport.dispose()
    }
  })
})
