import { afterEach, describe, expect, it, vi } from 'vitest'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import {
  buildWslForegroundVerificationScript,
  parseWslForegroundProcessRows,
  resolveVerifiedWslForegroundAgentProof,
  selectWslForegroundAgentCandidate
} from './wsl-foreground-agent-identity'
import type { VerifiedForegroundProcessProof } from './verified-foreground-process-proof'

vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: vi.fn()
}))

const gate = vi.hoisted(() => ({ running: true }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  isWslDistroRunning: vi.fn(async () => gate.running),
  isWslDistroRunningForBackgroundWork: vi.fn(async () => gate.running)
}))

type WslResult = Awaited<ReturnType<typeof runWslProcess>>

const BEGIN = 'ORCA_WSL_FOREGROUND_BEGIN'
const END = 'ORCA_WSL_FOREGROUND_END'
const VERIFIED = 'ORCA_WSL_FOREGROUND_VERIFIED'

function wslResult(code: number, stdout = '', overrides: Partial<WslResult> = {}): WslResult {
  return {
    environmentResolved: true,
    code,
    stdout,
    stderr: '',
    timedOut: false,
    outputTruncated: false,
    ...overrides
  }
}

function encodedCommand(tokens: readonly string[]): string {
  return `b64:${Buffer.from(`${tokens.join('\0')}\0`).toString('base64')}`
}

function tableRow(fields: {
  pid: number
  ppid: number
  pgid: number
  tpgid: number
  tty?: number
  start: string
  state?: string
  comm: string
  exe: string
  cwd?: string
  commandTokens: readonly string[]
}): string {
  return [
    fields.pid,
    fields.ppid,
    fields.pgid,
    fields.tpgid,
    fields.tty ?? 1,
    fields.start,
    fields.state ?? 'S+',
    fields.comm,
    fields.exe,
    fields.cwd ?? '/home/u',
    encodedCommand(fields.commandTokens)
  ].join('\t')
}

function tableOutput(rows: readonly string[]): string {
  return [BEGIN, ...rows, END].join('\n')
}

function verifiedTable(rows: readonly string[]): string {
  return `${tableOutput(rows)}\n${VERIFIED}\n`
}

const SHELL_ROW = tableRow({
  pid: 100,
  ppid: 1,
  pgid: 100,
  tpgid: 200,
  start: '10',
  state: 'S',
  comm: 'bash',
  exe: '/usr/bin/bash',
  commandTokens: ['bash']
})

const STEP_ROW = tableRow({
  pid: 200,
  ppid: 100,
  pgid: 200,
  tpgid: 200,
  start: '500',
  comm: 'step',
  exe: '/home/u/.stepcode/bin/step',
  commandTokens: ['/home/u/.stepcode/bin/step', '--', 'prompt\nwith\ttab']
})

const BACKGROUND_STEP_ROW = tableRow({
  pid: 300,
  ppid: 100,
  pgid: 300,
  tpgid: 200,
  start: '600',
  state: 'S',
  comm: 'step',
  exe: '/home/u/.stepcode/bin/step',
  commandTokens: ['/home/u/.stepcode/bin/step']
})

function proofAgentName(proof: VerifiedForegroundProcessProof | null) {
  return proof?.verifiedForegroundAgent ?? null
}

async function resolveWslAgentName(
  ...args: Parameters<typeof resolveVerifiedWslForegroundAgentProof>
) {
  return proofAgentName(await resolveVerifiedWslForegroundAgentProof(...args))
}

afterEach(() => {
  gate.running = true
  vi.mocked(runWslProcess).mockReset()
})

describe('WSL guest foreground Step Code identity', () => {
  it('selects the pane foreground agent row and never runs the candidate in its check script', async () => {
    const rows = parseWslForegroundProcessRows(tableOutput([SHELL_ROW, STEP_ROW]))
    expect(rows).not.toBeNull()
    expect(rows![1]?.commandTokens).toEqual(['/home/u/.stepcode/bin/step'])
    const candidate = selectWslForegroundAgentCandidate(rows!, 'pane:one')
    expect(candidate).toMatchObject({
      agent: 'step',
      pid: 200,
      startToken: '500',
      tty: 1,
      pgid: 200,
      tpgid: 200,
      executablePath: '/home/u/.stepcode/bin/step',
      commandTokens: ['/home/u/.stepcode/bin/step']
    })

    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
      .mockResolvedValueOnce(wslResult(0, verifiedTable([SHELL_ROW, STEP_ROW])))
    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })).resolves.toBe(
      'step'
    )

    const tableCall = vi.mocked(runWslProcess).mock.calls[0]?.[0]
    expect(tableCall?.script).toContain("export PATH='/usr/bin:/bin'")
    const verifyCall = vi.mocked(runWslProcess).mock.calls[1]?.[0]
    const script = verifyCall?.script ?? ''
    expect(script).toContain("export PATH='/usr/bin:/bin'")
    expect(script).toContain('_orca_static_target="/proc/$_orca_verify_pid/exe"')
    expect(script).toContain('"$3" = "$_orca_verify_pgid"')
    expect(script).toContain('"$5" = "$_orca_verify_tty"')
    expect(script).toContain('"$6" = "$_orca_verify_tpgid"')
    expect(script).toContain('ORCA_PANE_KEY=$_orca_verify_pane')
    expect(script.match(/_orca_verify_live \|\| exit 1/g)).toHaveLength(2)
    expect(script).toContain('.stepcode/config.toml')
    expect(script).toContain('LC_ALL=C grep -a -q -i -F')
    expect(script).not.toMatch(/\bexec\b/)
    expect(script).not.toContain('prompt')
  })

  it('accepts Step Code and rejects Smallstep through the guest static marker check', async () => {
    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
      .mockResolvedValueOnce(wslResult(0, verifiedTable([SHELL_ROW, STEP_ROW])))
    await expect(
      resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:smallstep' })
    ).resolves.toBe('step')

    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
      .mockResolvedValueOnce(wslResult(1))
    await expect(
      resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:smallstep' })
    ).resolves.toBeNull()
  })

  it('rejects background jobs and ambiguous foreground matches, including during verification', async () => {
    const backgroundRows = parseWslForegroundProcessRows(
      tableOutput([SHELL_ROW, BACKGROUND_STEP_ROW])
    )
    expect(backgroundRows).not.toBeNull()
    expect(selectWslForegroundAgentCandidate(backgroundRows!, 'pane:one')).toBeNull()

    const mixedRows = parseWslForegroundProcessRows(
      tableOutput([SHELL_ROW, BACKGROUND_STEP_ROW, STEP_ROW])
    )
    expect(selectWslForegroundAgentCandidate(mixedRows!, 'pane:one')?.pid).toBe(200)

    const secondStep = tableRow({
      pid: 201,
      ppid: 100,
      pgid: 200,
      tpgid: 200,
      start: '700',
      comm: 'step',
      exe: '/home/u/.stepcode/bin/step',
      commandTokens: ['/home/u/.stepcode/bin/step']
    })
    const ambiguousRows = parseWslForegroundProcessRows(
      tableOutput([SHELL_ROW, STEP_ROW, secondStep])
    )
    expect(selectWslForegroundAgentCandidate(ambiguousRows!, 'pane:one')).toBeNull()
    for (const fresh of [
      [SHELL_ROW, STEP_ROW, secondStep],
      [SHELL_ROW, secondStep]
    ]) {
      vi.mocked(runWslProcess)
        .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
        .mockResolvedValueOnce(wslResult(0, verifiedTable(fresh)))
      await expect(
        resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })
      ).resolves.toBeNull()
    }
  })

  it('requires live state, positive tty and matching foreground group for shells and roots', () => {
    const deadShell = tableOutput([
      tableRow({
        pid: 100,
        ppid: 1,
        pgid: 100,
        tpgid: 200,
        start: '10',
        state: 'T',
        comm: 'bash',
        exe: '/usr/bin/bash',
        commandTokens: ['bash']
      }),
      STEP_ROW
    ])
    expect(
      selectWslForegroundAgentCandidate(parseWslForegroundProcessRows(deadShell)!, 'pane:one')
    ).toBeNull()

    const stoppedAgent = tableOutput([
      SHELL_ROW,
      tableRow({
        pid: 200,
        ppid: 100,
        pgid: 200,
        tpgid: 200,
        start: '500',
        state: 'Z',
        comm: 'step',
        exe: '/home/u/.stepcode/bin/step',
        commandTokens: ['/home/u/.stepcode/bin/step']
      })
    ])
    expect(
      selectWslForegroundAgentCandidate(parseWslForegroundProcessRows(stoppedAgent)!, 'pane:one')
    ).toBeNull()

    const rootRow = tableRow({
      pid: 500,
      ppid: 1,
      pgid: 500,
      tpgid: 500,
      start: '900',
      comm: 'step',
      exe: '/home/u/.stepcode/bin/step',
      commandTokens: ['/home/u/.stepcode/bin/step']
    })
    expect(
      selectWslForegroundAgentCandidate(
        parseWslForegroundProcessRows(tableOutput([rootRow]))!,
        'pane:root'
      )
    ).toMatchObject({ pid: 500, tty: 1, pgid: 500, tpgid: 500 })

    const rootWithToolShell = tableOutput([
      rootRow,
      tableRow({
        pid: 501,
        ppid: 500,
        pgid: 500,
        tpgid: 500,
        start: '901',
        comm: 'sh',
        exe: '/bin/sh',
        commandTokens: ['sh', '-c', 'echo hi']
      })
    ])
    expect(
      selectWslForegroundAgentCandidate(
        parseWslForegroundProcessRows(rootWithToolShell)!,
        'pane:root'
      )
    ).toMatchObject({ pid: 500, tty: 1, pgid: 500, tpgid: 500 })

    const toolShell = tableRow({
      pid: 501,
      ppid: 500,
      pgid: 500,
      tpgid: 500,
      start: '901',
      comm: 'sh',
      exe: '/bin/sh',
      commandTokens: ['sh', '-c', 'step']
    })
    const descendantStep = tableRow({
      pid: 502,
      ppid: 501,
      pgid: 500,
      tpgid: 500,
      start: '902',
      comm: 'step',
      exe: '/home/u/.stepcode/bin/step',
      commandTokens: ['/home/u/.stepcode/bin/step']
    })
    const wrapperRoot = tableRow({
      pid: 500,
      ppid: 1,
      pgid: 500,
      tpgid: 500,
      start: '900',
      comm: 'timeout',
      exe: '/usr/bin/timeout',
      commandTokens: ['timeout', '1h', 'step']
    })
    expect(
      selectWslForegroundAgentCandidate(
        parseWslForegroundProcessRows(tableOutput([wrapperRoot, toolShell, descendantStep]))!,
        'pane:root'
      )
    ).toBeNull()
    expect(
      selectWslForegroundAgentCandidate(
        parseWslForegroundProcessRows(tableOutput([rootRow, toolShell, descendantStep]))!,
        'pane:root'
      )
    ).toBeNull()
    const detachedRoot = tableRow({
      pid: 500,
      ppid: 1,
      pgid: 500,
      tpgid: 600,
      start: '900',
      comm: 'timeout',
      exe: '/usr/bin/timeout',
      commandTokens: ['timeout']
    })
    expect(
      selectWslForegroundAgentCandidate(
        parseWslForegroundProcessRows(tableOutput([detachedRoot, toolShell, descendantStep]))!,
        'pane:root'
      )
    ).toBeNull()

    for (const invalidRoot of [
      tableRow({
        pid: 500,
        ppid: 1,
        pgid: 500,
        tpgid: 600,
        start: '900',
        comm: 'step',
        exe: '/home/u/.stepcode/bin/step',
        commandTokens: ['/home/u/.stepcode/bin/step']
      }),
      tableRow({
        pid: 500,
        ppid: 1,
        pgid: 500,
        tpgid: 500,
        tty: 0,
        start: '900',
        comm: 'step',
        exe: '/home/u/.stepcode/bin/step',
        commandTokens: ['/home/u/.stepcode/bin/step']
      }),
      tableRow({
        pid: 500,
        ppid: 1,
        pgid: 500,
        tpgid: 500,
        start: '900',
        state: 'Z',
        comm: 'step',
        exe: '/home/u/.stepcode/bin/step',
        commandTokens: ['/home/u/.stepcode/bin/step']
      })
    ]) {
      expect(
        selectWslForegroundAgentCandidate(
          parseWslForegroundProcessRows(tableOutput([invalidRoot]))!,
          'pane:root'
        )
      ).toBeNull()
    }
  })

  it('rejects malformed, missing and truncated guest evidence conservatively', async () => {
    expect(parseWslForegroundProcessRows(`${BEGIN}\n${SHELL_ROW}\n`)).toBeNull()
    expect(parseWslForegroundProcessRows(tableOutput([`${BEGIN}\n${SHELL_ROW}`]))).toBeNull()
    expect(parseWslForegroundProcessRows(tableOutput([SHELL_ROW, STEP_ROW, BEGIN]))).toBeNull()
    expect(
      parseWslForegroundProcessRows(tableOutput(['200\t100\t200\t200\t1\t500\tS\tstep']))
    ).toBeNull()
    expect(
      parseWslForegroundProcessRows(
        tableOutput(['200\t100\t200\t200\t1\t\tS\tstep\t/home/u/step\t/home/u\tb64:c3RlcA=='])
      )
    ).toBeNull()

    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: null })).resolves.toBeNull()
    expect(runWslProcess).not.toHaveBeenCalled()

    vi.mocked(runWslProcess).mockResolvedValueOnce(wslResult(1))
    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })).resolves.toBeNull()

    vi.mocked(runWslProcess).mockResolvedValueOnce(wslResult(0, `${BEGIN}\n${SHELL_ROW}\n`))
    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })).resolves.toBeNull()

    vi.mocked(runWslProcess).mockResolvedValueOnce(
      wslResult(0, tableOutput([SHELL_ROW, STEP_ROW]), { outputTruncated: true })
    )
    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })).resolves.toBeNull()

    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
      .mockResolvedValueOnce(
        wslResult(0, verifiedTable([SHELL_ROW, STEP_ROW]), { outputTruncated: true })
      )
    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })).resolves.toBeNull()

    // Missing the verified fence marker after code 0 still fails closed.
    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })).resolves.toBeNull()
  })

  it('does not start a stopped distro for passive foreground reads', async () => {
    gate.running = false
    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })).resolves.toBeNull()
    expect(runWslProcess).not.toHaveBeenCalled()
  })

  it('rejects a candidate whose process incarnation changes during static verification', async () => {
    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
      .mockResolvedValueOnce(wslResult(1))

    const script = buildWslForegroundVerificationScript({
      agent: 'step',
      paneKey: 'pane:one',
      pid: 200,
      startToken: '500',
      tty: 1,
      pgid: 200,
      tpgid: 200,
      executablePath: '/home/u/.stepcode/bin/step',
      cwd: '/home/u',
      commandTokens: ['/home/u/.stepcode/bin/step']
    })
    expect(script).not.toBeNull()
    expect(script?.match(/_orca_verify_live \|\| exit 1/g)).toHaveLength(2)
    expect(script).not.toMatch(/\bexec\b/)

    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:one' })).resolves.toBeNull()
  })

  it('resolves runtime wrappers without returning prompt content and checks env-file dependencies', async () => {
    const wrapperShell = tableRow({
      pid: 100,
      ppid: 1,
      pgid: 100,
      tpgid: 300,
      start: '10',
      state: 'S',
      comm: 'bash',
      exe: '/usr/bin/bash',
      commandTokens: ['bash']
    })
    const wrapperRow = tableRow({
      pid: 300,
      ppid: 100,
      pgid: 300,
      tpgid: 300,
      start: '700',
      comm: 'node',
      exe: '/usr/bin/node',
      cwd: '/home/u/app',
      commandTokens: [
        'node',
        '--env-file',
        'step.env',
        'front/current/../step.mjs',
        '--',
        'prompt\nwith\ttab'
      ]
    })
    const target = {
      runtime: 'node',
      executablePath: '/usr/bin/node-real',
      scriptPath: '/home/u/app/step-wrapper.mjs'
    }
    const pinned = tableRow({
      pid: 300,
      ppid: 100,
      pgid: 300,
      tpgid: 300,
      start: '700',
      comm: 'node-real',
      exe: target.executablePath,
      commandTokens: [target.executablePath, target.scriptPath, '--', 'private prompt']
    })
    const pinnedRows = parseWslForegroundProcessRows(tableOutput([wrapperShell, pinned]), target)!
    const selected = selectWslForegroundAgentCandidate(pinnedRows, 'pane:node', target)
    expect(selected?.commandTokens).toEqual([target.executablePath, target.scriptPath])
    expect(
      selectWslForegroundAgentCandidate(pinnedRows, 'pane:node', {
        ...target,
        scriptPath: '/home/u/app/other.mjs'
      })
    ).toBeNull()
    expect(buildWslForegroundVerificationScript(selected!)).toContain(
      "_orca_static_script='/home/u/app/step-wrapper.mjs'"
    )

    for (const commandTokens of [['/opt/step'], ['/bin/node', '/opt/step.mjs']]) {
      const child = tableRow({
        pid: 301,
        ppid: 300,
        pgid: 300,
        tpgid: 300,
        start: '701',
        comm: 'step',
        exe: commandTokens[0],
        commandTokens
      })
      const shared = parseWslForegroundProcessRows(
        tableOutput([wrapperShell, pinned, child]),
        target
      )!
      expect(selectWslForegroundAgentCandidate(shared, 'pane:node', target)).toBeNull()
    }

    const rows = parseWslForegroundProcessRows(tableOutput([wrapperShell, wrapperRow]))
    expect(rows).not.toBeNull()
    const candidate = selectWslForegroundAgentCandidate(rows!, 'pane:node')
    expect(candidate).toMatchObject({
      agent: 'step',
      pid: 300,
      tty: 1,
      pgid: 300,
      tpgid: 300,
      executablePath: '/usr/bin/node',
      cwd: '/home/u/app',
      commandTokens: ['node', '--env-file', 'step.env', 'front/current/../step.mjs']
    })

    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([wrapperShell, wrapperRow])))
      .mockResolvedValueOnce(wslResult(0, verifiedTable([wrapperShell, wrapperRow])))
    await expect(resolveWslAgentName({ distro: 'Ubuntu', paneKey: 'pane:node' })).resolves.toBe(
      'step'
    )

    const script = vi.mocked(runWslProcess).mock.calls[1]?.[0]?.script ?? ''
    expect(script).toContain("_orca_static_script='/home/u/app/front/step.mjs'")
    expect(script).toContain("_orca_verify_cwd='/home/u/app'")
    expect(script).toContain('if [ ! -f "$_orca_static_env" ]; then exit 1; fi')
    expect(script).not.toContain('prompt')
    expect(script).not.toMatch(/\bexec\b/)
  })

  it('derives guest process keys per pid and start token and none when verification fails', async () => {
    const proofFor = async (pid: number, start: string) => {
      const shell = tableRow({
        pid: 100,
        ppid: 1,
        pgid: 100,
        tpgid: pid,
        start: '10',
        state: 'S',
        comm: 'bash',
        exe: '/usr/bin/bash',
        commandTokens: ['bash']
      })
      const step = tableRow({
        pid,
        ppid: 100,
        pgid: pid,
        tpgid: pid,
        start,
        comm: 'step',
        exe: '/home/u/.stepcode/bin/step',
        commandTokens: ['/home/u/.stepcode/bin/step']
      })
      vi.mocked(runWslProcess)
        .mockResolvedValueOnce(wslResult(0, tableOutput([shell, step])))
        .mockResolvedValueOnce(wslResult(0, verifiedTable([shell, step])))
      return resolveVerifiedWslForegroundAgentProof({
        distro: 'Ubuntu',
        paneKey: `pane:${pid}:${start}`
      })
    }
    const first = await proofFor(200, '500')
    expect(first?.verifiedForegroundAgent).toBe('step')
    expect(first?.verifiedForegroundProcessKey).toBeTruthy()
    const reused = await proofFor(200, '501')
    const otherPid = await proofFor(201, '500')
    expect(reused?.verifiedForegroundAgent).toBe('step')
    expect(reused?.verifiedForegroundProcessKey).toBeTruthy()
    expect(otherPid?.verifiedForegroundAgent).toBe('step')
    expect(otherPid?.verifiedForegroundProcessKey).toBeTruthy()
    expect(reused?.verifiedForegroundProcessKey).not.toBe(first?.verifiedForegroundProcessKey)
    expect(otherPid?.verifiedForegroundProcessKey).not.toBe(first?.verifiedForegroundProcessKey)
    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
      .mockResolvedValueOnce(wslResult(1))
    await expect(
      resolveVerifiedWslForegroundAgentProof({ distro: 'Ubuntu', paneKey: 'pane:fail' })
    ).resolves.toBeNull()
  })

  it('shares queued reads but rejects a later decision after Step exits during an earlier read', async () => {
    const sampled = Promise.withResolvers<void>()
    const release = Promise.withResolvers<WslResult>()
    vi.mocked(runWslProcess)
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW, STEP_ROW])))
      .mockImplementationOnce(() => {
        sampled.resolve()
        return release.promise
      })
      .mockResolvedValueOnce(wslResult(0, tableOutput([SHELL_ROW])))
    const firstRead = resolveVerifiedWslForegroundAgentProof({
      distro: 'Ubuntu',
      paneKey: 'pane:shared'
    })
    const secondRead = resolveVerifiedWslForegroundAgentProof({
      distro: 'ubuntu',
      paneKey: 'pane:shared'
    })
    await sampled.promise
    const afterExit = resolveVerifiedWslForegroundAgentProof({
      distro: 'Ubuntu',
      paneKey: 'pane:shared'
    })
    release.resolve(wslResult(0, verifiedTable([SHELL_ROW, STEP_ROW])))
    const [first, second, later] = await Promise.all([firstRead, secondRead, afterExit])
    expect(first?.verifiedForegroundAgent).toBe('step')
    expect(first?.verifiedForegroundProcessKey).toBeTruthy()
    expect(second).toBe(first)
    expect(later).toBeNull()
  })
})
