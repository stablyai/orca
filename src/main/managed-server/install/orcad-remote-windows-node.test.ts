import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, basename, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getRemoteHostPlatform,
  normalizeWindowsRemotePath
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  ORCAD_WINDOWS_ENTRY_MARKER,
  ORCAD_WINDOWS_RUNTIME_MARKER
} from '../host-state/orcad-windows-host-script'
import { preflightOrcadCandidate } from '../activation/orcad-candidate-preflight'
import type { OrcadHostTransport } from './orcad-host-transport'
import {
  readWindowsOrcadSlotEntry,
  readWindowsOrcadSlotRuntime
} from './orcad-remote-launch-windows'
import {
  installOrcadWindowsHostScript,
  OrcadWindowsCommandLineError,
  orcadWindowsNodeCommandLine
} from './orcad-remote-windows-node'

const WIN_HOST = getRemoteHostPlatform('win32-x64')
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const ENCODED_PREFIX = 'powershell.exe -NoProfile -NonInteractive -EncodedCommand '

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function decodeEncodedCommand(command: string): string {
  expect(command.startsWith(ENCODED_PREFIX)).toBe(true)
  return Buffer.from(command.slice(ENCODED_PREFIX.length), 'base64').toString('utf16le')
}

function fakeTransport(
  handler: (command: string) => { code: number; stdout?: string; stderr?: string }
): { transport: OrcadHostTransport; commands: string[] } {
  const commands: string[] = []
  const transport: OrcadHostTransport = {
    getTarget: () => ({ kind: 'local', id: 'win-test', label: 'win-test' }),
    usesSystemSshTransport: () => false,
    getConnectGeneration: () => 1,
    writeFile: async () => {},
    uploadDirectory: async () => {},
    exec: async (command) => {
      commands.push(command)
      const result = handler(command)
      const channel = Object.assign(new PassThrough({ emitClose: false }), {
        stdin: new PassThrough(),
        stderr: new PassThrough(),
        close: () => channel.destroy()
      })
      setImmediate(() => {
        if (result.stderr) {
          channel.stderr.write(result.stderr)
        }
        channel.stderr.end()
        if (result.stdout) {
          channel.write(result.stdout)
        }
        channel.end()
        channel.emit('close', result.code)
      })
      return channel
    }
  }
  return { transport, commands }
}

function slotAnswer(runtime: string, entry: string): string {
  return [
    `${ORCAD_WINDOWS_RUNTIME_MARKER} ${Buffer.from(runtime, 'utf8').toString('base64')}`,
    `${ORCAD_WINDOWS_ENTRY_MARKER} ${Buffer.from(entry, 'utf8').toString('base64')}`,
    ''
  ].join('\n')
}

describe('orcadWindowsNodeCommandLine', () => {
  it('emits forward-slash bare commands with no backslashes for standard drive paths', () => {
    const command = orcadWindowsNodeCommandLine(
      'C:\\Users\\example\\.orca-remote\\runtimes\\node-abc\\node.exe',
      [
        'C:/Users/example/.orca-remote/orcad-1.0/orcad-server.js',
        '--profile-preflight',
        '1234-nonce',
        '--env',
        'ORCA_USER_DATA=C:/Users/example/.orca',
        'arg with spaces'
      ]
    )
    expect(command).not.toContain('\\')
    expect(command).toBe(
      'C:/Users/example/.orca-remote/runtimes/node-abc/node.exe ' +
        'C:/Users/example/.orca-remote/orcad-1.0/orcad-server.js ' +
        '--profile-preflight "1234-nonce" --env ORCA_USER_DATA=C:/Users/example/.orca "arg with spaces"'
    )
  })

  it('uses encoded PowerShell with exit-code forwarding for backslashes, special chars, UNC, spaces, and standalone orcad.exe', () => {
    const cases = [
      {
        exe: 'C:\\Users\\example\\node.exe',
        args: ['C:\\Users\\example\\orcad-server.js'],
        expectScrub: false
      },
      {
        exe: 'C:\\Users\\example\\node.exe',
        args: ['%TEMP%', '$HOME', '`id`', 'a"b', 'bang!', ''],
        expectScrub: false
      },
      {
        exe: 'C:\\Program Files\\nodejs\\node.exe',
        args: ['C:/x/s.js'],
        expectScrub: false
      },
      {
        exe: '\\\\server\\share\\node.exe',
        args: ['C:/x/s.js'],
        expectScrub: false
      },
      {
        exe: 'C:\\Users\\example\\.orca-remote\\orcad-1.0\\orcad.exe',
        args: ['--profile-preflight', 'nonce'],
        expectScrub: true
      }
    ]
    for (const testCase of cases) {
      const command = orcadWindowsNodeCommandLine(testCase.exe, testCase.args)
      expect(command.startsWith(ENCODED_PREFIX)).toBe(true)
      const decoded = decodeEncodedCommand(command)
      expect(decoded).toContain('$LASTEXITCODE = $null;')
      expect(decoded).toContain('if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE };')
      expect(decoded).toContain('if (-not $orcaOk) { exit 1 }')
      expect(decoded.includes('Remove-Item Env:BUN_BE_BUN,Env:BUN_OPTIONS')).toBe(
        testCase.expectScrub
      )
    }
  })

  it('rejects NUL bytes with OrcadWindowsCommandLineError', () => {
    expect(() => orcadWindowsNodeCommandLine('C:/node.exe', ['bad\0arg'])).toThrow(
      OrcadWindowsCommandLineError
    )
  })
})

describe('Windows slot-runtime normalization, staging errors, and preflight exit 127', () => {
  it('normalizes backslash slot-runtime outputs and preserves empty standalone entry', () => {
    const nodeAnswer = slotAnswer(
      'C:\\Users\\example\\.orca-remote\\runtimes\\node-abc\\node.exe',
      'C:\\Users\\example\\.orca-remote\\orcad-1.0\\orcad-server.js'
    )
    expect(readWindowsOrcadSlotRuntime(nodeAnswer)).toBe(
      'C:/Users/example/.orca-remote/runtimes/node-abc/node.exe'
    )
    expect(readWindowsOrcadSlotEntry(nodeAnswer, WIN_HOST, 'C:/slot')).toBe(
      'C:/Users/example/.orca-remote/orcad-1.0/orcad-server.js'
    )

    const standaloneAnswer = slotAnswer('C:\\Users\\example\\.orca-remote\\slot\\orcad.exe', '')
    expect(readWindowsOrcadSlotRuntime(standaloneAnswer)).toBe(
      'C:/Users/example/.orca-remote/slot/orcad.exe'
    )
    expect(readWindowsOrcadSlotEntry(standaloneAnswer, WIN_HOST, 'C:/slot')).toBe('')
  })

  it('surfaces remote exit status and stderr when host script staging fails', async () => {
    const { transport } = fakeTransport((command) =>
      command.includes('script-present')
        ? { code: 1, stderr: 'missing' }
        : { code: 127, stderr: 'bash: C:Usersexamplenode.exe: command not found' }
    )
    await expect(
      installOrcadWindowsHostScript(
        { conn: transport, host: WIN_HOST },
        'C:/Users/example/.orca-remote'
      )
    ).rejects.toThrow(/exit 127.*command not found/u)
  })

  it('normalizes preflight slot-runtime paths and treats exit 127 as unanswered instead of native_preflight', async () => {
    const answer = slotAnswer(
      'C:\\Users\\example\\.orca-remote\\runtimes\\node-abc\\node.exe',
      'C:\\Users\\example\\.orca-remote\\orcad-1.0\\orcad-server.js'
    )
    const { transport, commands } = fakeTransport((command) =>
      command.includes('slot-runtime')
        ? { code: 0, stdout: answer }
        : { code: 127, stderr: 'bash: node.exe: command not found' }
    )
    const outcome = await preflightOrcadCandidate(
      {
        conn: transport,
        host: WIN_HOST,
        remoteInstallDir: 'C:/Users/example/.orca-remote/orcad-1.0',
        userDataDir: 'C:/Users/example/.orca',
        fullVersion: '1.0.0'
      },
      false
    )
    expect(commands).toHaveLength(2)
    expect(commands[0]).not.toContain('\\')
    expect(commands[1]).not.toContain('\\')
    expect(outcome).toMatchObject({ code: 'orcad_candidate_preflight_unanswered' })
    if ('failure' in outcome) {
      expect(outcome.failure).toMatch(/exit 127.*command not found/u)
    }
  })
})

describe.skipIf(process.platform !== 'win32')('cross-shell live round-trip on Windows', () => {
  function runInShell(shell: 'cmd' | 'powershell' | 'bash', command: string) {
    const result =
      shell === 'cmd'
        ? spawnSync('cmd.exe', ['/d', '/c', command], {
            encoding: 'utf8',
            windowsHide: true,
            windowsVerbatimArguments: true
          })
        : shell === 'powershell'
          ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
              encoding: 'utf8',
              windowsHide: true
            })
          : spawnSync(GIT_BASH, ['-c', command], {
              encoding: 'utf8',
              windowsHide: true
            })
    return { code: result.status ?? -1, stdout: result.stdout ?? '' }
  }

  it('preserves argv and exit codes identically across cmd.exe, PowerShell, and Git Bash', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wincmd-'))
    tempDirs.push(dir)
    const script = join(dir, 'echo-argv.js')
    writeFileSync(
      script,
      [
        'const args = process.argv.slice(2);',
        "const exitArg = args.find((a) => a.startsWith('exit='));",
        'if (exitArg) process.exit(Number(exitArg.slice(5)));',
        'console.log(JSON.stringify(args));'
      ].join('\n')
    )
    const nodeLinkDir = join(dir, 'nodebin')
    symlinkSync(dirname(process.execPath), nodeLinkDir, 'junction')
    const bareNode = join(nodeLinkDir, basename(process.execPath))
    const fastScript = normalizeWindowsRemotePath(script)
    const bareArgs = [
      fastScript,
      '--flag',
      '1234-nonce',
      'ORCA_USER_DATA=C:/Users/example/.orca',
      'arg with spaces'
    ]
    const bareCommand = orcadWindowsNodeCommandLine(bareNode, bareArgs)
    expect(bareCommand).not.toContain('\\')

    const fallbackArgs = [
      script,
      '',
      'after-empty',
      'a"b',
      'a"b c"d',
      'a "b" c',
      '"quoted"',
      '""',
      'a\\"b',
      'a\\"b c\\"d',
      'a\\\\"b c\\\\"d\\',
      'C:\\path\\with\\slashes\\',
      'C:\\path with spaces\\',
      'a\nb\\',
      '%TEMP%',
      '$HOME',
      '`id`',
      "it's",
      'bang!'
    ]
    const fallbackCommand = orcadWindowsNodeCommandLine(process.execPath, fallbackArgs)
    expect(fallbackCommand.startsWith(ENCODED_PREFIX)).toBe(true)

    const bareExitCommand = orcadWindowsNodeCommandLine(bareNode, [fastScript, 'exit=78'])
    const fallbackExitCommand = orcadWindowsNodeCommandLine(process.execPath, [script, 'exit=78'])
    const shells: ('cmd' | 'powershell' | 'bash')[] = existsSync(GIT_BASH)
      ? ['cmd', 'powershell', 'bash']
      : ['cmd', 'powershell']

    for (const shell of shells) {
      const bareResult = runInShell(shell, bareCommand)
      expect(bareResult.code, `bare:${shell}`).toBe(0)
      expect(JSON.parse(bareResult.stdout.trim()), `bare:${shell}`).toEqual(bareArgs.slice(1))

      const fallbackResult = runInShell(shell, fallbackCommand)
      expect(fallbackResult.code, `fallback:${shell}`).toBe(0)
      expect(JSON.parse(fallbackResult.stdout.trim()), `fallback:${shell}`).toEqual(
        fallbackArgs.slice(1)
      )

      // Outer `powershell.exe -Command` maps any non-zero external child exit to 1.
      const expectedExit = shell === 'powershell' ? 1 : 78
      expect(runInShell(shell, bareExitCommand).code, `bare-exit:${shell}`).toBe(expectedExit)
      expect(runInShell(shell, fallbackExitCommand).code, `fallback-exit:${shell}`).toBe(
        expectedExit
      )
    }
    try {
      execFileSync('powershell.exe', fallbackExitCommand.split(' ').slice(1), {
        encoding: 'utf8',
        windowsHide: true
      })
      throw new Error('expected direct encoded PowerShell exit 78')
    } catch (error) {
      const status =
        error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
          ? error.status
          : -1
      expect(status).toBe(78)
    }
  })
})
