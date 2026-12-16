import { describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import {
  orchestrationMutationRecoveryError,
  renderCommand
} from './orchestration-mutation-recovery'
import { RuntimeClientError } from '../../runtime/connection/types'

describe('orchestration mutation recovery', () => {
  it.runIf(process.platform !== 'win32')(
    'round trips POSIX recovery argv through /bin/sh',
    async () => {
      const values = ['with spaces', "apostrophe's", 'literal $(do-not-run)', 'line one\nline two']
      const command = renderCommand(
        [
          process.execPath,
          '-e',
          'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
          ...values
        ],
        'darwin'
      )

      const result = await runProcess({ program: '/bin/sh', args: ['-c', command] })

      expect(result).toMatchObject({ code: 0, stderr: '', timedOut: false })
      expect(JSON.parse(result.stdout)).toEqual(values)
    }
  )

  it.runIf(process.platform === 'win32')(
    'round trips Windows PowerShell recovery argv and stdin across PowerShell 5.1 and pwsh modes',
    async () => {
      const values = [
        'with spaces',
        'say "hi"',
        'path C:\\dir\\',
        'path C:\\dir\\" end "q"',
        '',
        'line1\nline2',
        "apostrophe's",
        'literal $(do-not-run)'
      ]
      const command = renderCommand(
        [
          process.execPath,
          '-e',
          'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>console.log(JSON.stringify({argv:process.argv.slice(1),stdin:s.trim()})))',
          ...values
        ],
        'win32',
        { ORCA_TERMINAL_WINDOWS_SHELL: 'powershell.exe' }
      )
      const expectedUnpiped = { argv: values, stdin: '' }
      const expectedPiped = { argv: values, stdin: 'from stdin' }

      const ps5 = await runProcess({
        program: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-Command', `${command}; 'from stdin' | ${command}`]
      })
      expect(ps5).toMatchObject({ code: 0, stderr: '', timedOut: false })
      expect(
        ps5.stdout
          .trim()
          .split(/\r?\n/)
          .map((line) => JSON.parse(line))
      ).toEqual([expectedUnpiped, expectedPiped])

      const pwsh = await runProcess({
        program: 'pwsh.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          // Shadowing Test-Path under Legacy replays pwsh 7.0-7.2, which lacks $PSNativeCommandArgumentPassing.
          `foreach ($m in 'Windows','Standard','Legacy') { $PSNativeCommandArgumentPassing = $m; ${command} }; & { function Test-Path { $false }; $PSNativeCommandArgumentPassing = 'Legacy'; ${command} }; 'from stdin' | ${command}`
        ]
      })
      expect(pwsh).toMatchObject({ code: 0, stderr: '', timedOut: false })
      expect(
        pwsh.stdout
          .trim()
          .split(/\r?\n/)
          .map((line) => JSON.parse(line))
      ).toEqual([expectedUnpiped, expectedUnpiped, expectedUnpiped, expectedUnpiped, expectedPiped])
    }
  )

  it.each([
    [
      'split',
      ['orca', 'orchestration', 'send', '--pairing-code', 'split-secret', '--subject', 'status'],
      'split-secret'
    ],
    [
      'equals',
      ['orca', 'orchestration', 'send', '--pairing-code=equals-secret', '--subject', 'status'],
      'equals-secret'
    ],
    [
      'dispatch split',
      [
        'orca',
        'orchestration',
        'send',
        '--dispatch-capability',
        'split-dispatch-secret',
        '--subject',
        'status'
      ],
      'split-dispatch-secret'
    ],
    [
      'dispatch equals',
      [
        'orca',
        'orchestration',
        'send',
        '--dispatch-capability=equals-dispatch-secret',
        '--subject',
        'status'
      ],
      'equals-dispatch-secret'
    ]
  ])('blocks recovery and removes %s credentials', (_name, originalCommand, secret) => {
    const result = orchestrationMutationRecoveryError(
      new RuntimeClientError('runtime_timeout', 'request timed out', {
        orchestrationRequestId: 'request_secret',
        originalCommand
      })
    ) as RuntimeClientError
    const output = JSON.stringify({ message: result.message, data: result.data })

    expect(output).not.toContain(secret)
    expect(result.message).toContain('Recovery is blocked')
    expect(result.data).toMatchObject({
      recovery: {
        orchestrationRequestId: 'request_secret',
        recoveryBlocked: true
      }
    })
    expect(result.data).not.toHaveProperty('originalCommand')
    expect((result.data as { recovery: object }).recovery).not.toHaveProperty('retryCommand')
  })

  it('answers mail still being delivered on a paired server with a retry of the same request', () => {
    const result = orchestrationMutationRecoveryError(
      new RuntimeClientError(
        'delivery_in_progress',
        'This mail is still being delivered on devB; nothing more was applied.',
        {
          orchestrationRequestId: 'request_slow',
          originalCommand: ['orca', 'orchestration', 'send', '--on', 'devB', '--subject', 'hi']
        }
      )
    )

    if (!(result instanceof RuntimeClientError)) {
      throw new Error('expected a recovery error')
    }
    expect(result.data).toMatchObject({
      recovery: {
        retryCommand: [
          'orca',
          'orchestration',
          'send',
          '--on',
          'devB',
          '--subject',
          'hi',
          '--retry-request',
          'request_slow'
        ],
        disposition: 'in_progress'
      }
    })
    expect(result.message).toContain('--retry-request request_slow')
  })

  it('keeps plain Windows cmd tokens unquoted while still quoting spaces, =, and percent signs', () => {
    const rendered = renderCommand(
      [
        'orca-dev',
        'orchestration',
        'send',
        '--on',
        'devB',
        '--subject',
        'two words',
        '--note=100% safe',
        '--retry-request',
        'request_slow'
      ],
      'win32',
      { ComSpec: 'C:\\Windows\\System32\\cmd.exe', PROMPT: '$P$G' }
    )

    expect(rendered).toBe(
      'orca-dev orchestration send --on devB --subject "two words" "--note=100"^%" safe" --retry-request request_slow'
    )
  })

  it('renders for the active Windows shell instead of ComSpec, which every Windows shell inherits', () => {
    const command = ['orca', 'send', "--note=it's 100%"]
    const comSpec = { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
    const globalShell = { SHELL: 'C:\\msys64\\usr\\bin\\bash.exe' }
    const powerShell = "orca send '--note=it''s 100%'"
    const posix = `orca send '--note=it'"'"'s 100%'`

    expect(renderCommand(command, 'win32', comSpec)).toBe(powerShell)
    expect(renderCommand(command, 'win32', { ...comSpec, ...globalShell })).toBe(powerShell)
    expect(renderCommand(command, 'win32', { ...comSpec, MSYSTEM: 'MINGW64' })).toBe(posix)
    expect(renderCommand(command, 'win32', { ...comSpec, ORCA_CLI_WSL_DISTRO: 'Ubuntu' })).toBe(
      posix
    )
    expect(renderCommand(command, 'win32', { ...comSpec, PROMPT: '$P$G' })).toBe(
      'orca send "--note=it\'s 100"^%""'
    )
    // A cmd user with a global SHELL keeps the cmd hints they got before.
    expect(renderCommand(command, 'win32', { ...comSpec, ...globalShell, PROMPT: '$P$G' })).toBe(
      'orca send "--note=it\'s 100"^%""'
    )
  })

  it('leaves PowerShell barewords unquoted unless PowerShell would reparse them', () => {
    expect(
      renderCommand(
        ['orca', 'orchestration', 'worker-show', '--dispatch', 'd1', '--json'],
        'win32',
        {}
      )
    ).toBe('orca orchestration worker-show --dispatch d1 --json')
    expect(
      renderCommand(['C:\\Orca\\orca.cmd', '1e5', '-Dmaven.test=1', 'two words'], 'win32', {})
    ).toBe("& 'C:\\Orca\\orca.cmd' '1e5' '-Dmaven.test=1' 'two words'")
  })
})
