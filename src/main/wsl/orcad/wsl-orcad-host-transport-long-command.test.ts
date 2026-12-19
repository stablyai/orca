import { spawn as spawnChild } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { MAX_COMMAND_LINE_CHARS } from '../../../shared/shell/launch/windows-command-line-budget'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import {
  createWslOrcadHostTransport,
  WSL_STDIN_COMMAND_ARGV0,
  WSL_STDIN_COMMAND_SCRIPT
} from './wsl-orcad-host-transport'
import { fenceTransportOnStop, openWslConnectStopFence } from './wsl-orcad-connect-stop-fence'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import type { WslDistroGateNote } from '../discovery/wsl-background-distro-gate'
import { _resetWslBackgroundStopFencesForTests } from './wsl-orcad-background-stop-fences'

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

  it('lets a caller end the reader channel again without an error', async () => {
    const transport = transportRecordingCommandLines([])
    try {
      const channel = await transport.execWithClosedStdin!(
        `x='${'a'.repeat(MAX_COMMAND_LINE_CHARS)}'; true`
      )
      const errors: Error[] = []
      channel.on('error', (error: Error) => errors.push(error))
      channel.resume()
      await new Promise((resolve) => channel.once('close', resolve))
      // The reader's stdin is long finished; this end() must not try to end it again.
      channel.end()
      // A refused second end surfaces as an error within a tick or two.
      await new Promise((resolve) => setImmediate(resolve))
      expect(errors).toEqual([])
    } finally {
      transport.dispose()
    }
  })
})

describeOnPosix('WSL stdin command reader', () => {
  const runReader = (payload: string, declaredBytes: number) =>
    new Promise<{ code: number | null; stdout: string }>((resolve) => {
      const child = spawnChild(
        'sh',
        ['-c', WSL_STDIN_COMMAND_SCRIPT, WSL_STDIN_COMMAND_ARGV0, String(declaredBytes)],
        { stdio: 'pipe' }
      )
      let stdout = ''
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
      child.on('close', (code) => resolve({ code, stdout }))
      child.stdin.end(payload)
    })

  it('runs a payload of exactly the declared bytes, trailing newlines included', async () => {
    const payload = 'printf "%s" "é-ran"\n\n'
    expect(await runReader(payload, Buffer.byteLength(payload))).toEqual({
      code: 0,
      stdout: 'é-ran'
    })
  })

  it('refuses a truncated payload without running any of it', async () => {
    const payload = 'echo ran; echo rest'
    expect(await runReader(payload.slice(0, 9), Buffer.byteLength(payload))).toEqual({
      code: 99,
      stdout: ''
    })
  })
})

describeOnPosix.each([
  ['a proven stop', true],
  ['an unproven stop note', false]
])('WSL host transport stop fence at spawn after %s', (_kind, proven) => {
  // Proven: a running list omitted the distro. Unproven: a holder, link or loop ended.
  const stop = { kind: 'stopped', distro: 'Ubuntu', ...(proven ? { seen: true } : {}) } as const
  beforeEach(() => {
    _resetWslBackgroundStopFencesForTests()
  })

  it.each([
    ['short', 'echo short'],
    ['over-limit', `x='${'a'.repeat(MAX_COMMAND_LINE_CHARS)}'; true`]
  ])(
    'refuses the fallback wsl.exe for a %s command when the distro stops during the loop self-test',
    async (_kind, command) => {
      let note: (n: WslDistroGateNote) => void = () => {}
      const fence = openWslConnectStopFence('Ubuntu', (listener) => {
        note = listener
        return () => {}
      })
      const spawned: string[][] = []
      const spawn: PipedProcessSpawner = (spec) => {
        spawned.push([...(spec.args ?? [])])
        // The loop's wsl.exe: the user terminates the distro while it boots, and it never answers.
        note(stop)
        return spawnChild(process.execPath, ['-e', 'process.exit(1)'], { stdio: 'pipe' })
      }
      const base = createWslOrcadHostTransport({
        target: { kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' },
        spawn,
        user: null
      })
      const transport = fenceTransportOnStop(base, fence)
      try {
        await expect(transport.execWithClosedStdin!(command)).rejects.toBeInstanceOf(
          WslDistroNotRunningError
        )
        // Only the loop started; no second wsl.exe could boot the stopped distro again.
        expect(spawned).toHaveLength(1)
        expect(spawned[0]).toContain('orca-wsl-exec-loop')
      } finally {
        fence.dispose()
        base.dispose()
      }
    }
  )

  it('also gates transports derived with a command fence', async () => {
    let note: (n: WslDistroGateNote) => void = () => {}
    const fence = openWslConnectStopFence('Ubuntu', (listener) => {
      note = listener
      return () => {}
    })
    const spawned: string[][] = []
    const base = createWslOrcadHostTransport({
      target: { kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' },
      spawn: (spec) => {
        spawned.push([...(spec.args ?? [])])
        return spawnChild(process.execPath, ['-e', ''], { stdio: 'pipe' })
      },
      user: null,
      commandLoops: false
    })
    const derived = fenceTransportOnStop(base, fence).withCommandFence!('true;')
    note(stop)
    try {
      await expect(derived.exec('echo hi')).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(spawned).toEqual([])
    } finally {
      fence.dispose()
      base.dispose()
    }
  })
})
