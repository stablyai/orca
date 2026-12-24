import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { ORCAD_PROFILE_PREFLIGHT_FLAG } from '../../../shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import {
  ORCAD_COMPLETE_MANAGED_STOP_FLAG,
  ORCAD_MANAGED_STOP_REQUEST_FILE_FLAG
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  ORCAD_WINDOWS_ENTRY_MARKER,
  ORCAD_WINDOWS_HOST_SCRIPT_PRESENT,
  ORCAD_WINDOWS_RUNTIME_MARKER
} from '../host-state/orcad-windows-host-script'
import {
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from './orcad-host-transport'
import type { RemoteCommandChannel } from './remote-install-transport'
import {
  readWindowsOrcadSlotEntry,
  readWindowsOrcadSlotRuntime,
  windowsOrcadLaunchCommand
} from './orcad-remote-launch-windows'
import {
  OrcadWindowsCommandLineError,
  installOrcadWindowsHostScript,
  orcadWindowsNodeCommandLine,
  orcadWindowsPinnedNodePath,
  orcadWindowsSlotOpCommand
} from './orcad-remote-windows-node'

const WINDOWS_HOST = getRemoteHostPlatform('win32-x64')
const BASE_DIR = 'C:/Users/alice/.orca-remote'
const SLOT_DIR = `${BASE_DIR}/orcad-0.1.0+deadbeef`

function slotRuntimeOutput(runtime: string, entry?: string): string {
  const lines = [`${ORCAD_WINDOWS_RUNTIME_MARKER} ${Buffer.from(runtime).toString('base64')}`]
  if (entry !== undefined) {
    lines.push(`${ORCAD_WINDOWS_ENTRY_MARKER} ${Buffer.from(entry).toString('base64')}`)
  }
  return `${lines.join('\r\n')}\r\n`
}

type FakeExecStep =
  | { kind: 'exit'; code: number; stdout?: string; stderr?: string }
  | { kind: 'error'; error: Error }

function createFakeWindowsTransport(
  steps: FakeExecStep[],
  options: { systemSsh?: boolean } = {}
): {
  conn: OrcadHostTransport
  commands: string[]
  writes: { path: string; contents: string }[]
} {
  const commands: string[] = []
  const writes: { path: string; contents: string }[] = []
  let index = 0

  const conn: OrcadHostTransport = {
    getTarget: () => ({
      id: 'win-host',
      label: 'win-host',
      host: 'win-host',
      port: 22,
      username: 'alice'
    }),
    usesSystemSshTransport: () => options.systemSsh === true,
    getConnectGeneration: () => 1,
    async writeFile(remotePath, contents) {
      writes.push({ path: remotePath, contents })
    },
    async uploadDirectory() {},
    async exec(command) {
      commands.push(command)
      const step = steps[index++] ?? { kind: 'exit', code: 0, stdout: '' }
      const stream = new PassThrough()
      const stderr = new PassThrough()
      let closed = false
      const emitClose = (code: number): void => {
        if (closed) {
          return
        }
        closed = true
        stream.emit('close', code)
      }
      const channel: RemoteCommandChannel = Object.assign(stream, {
        stdin: new PassThrough(),
        stderr,
        close() {
          setImmediate(() => {
            emitClose(1)
          })
        }
      })

      if (step.kind === 'exit') {
        setImmediate(() => {
          if (step.stdout) {
            stream.emit('data', Buffer.from(step.stdout, 'utf8'))
          }
          if (step.stderr) {
            stderr.emit('data', Buffer.from(step.stderr, 'utf8'))
          }
          emitClose(step.code)
        })
      } else {
        setImmediate(() => {
          stream.emit('error', step.error)
          emitClose(1)
        })
      }
      return channel
    }
  }

  return { conn, commands, writes }
}

describe('orcadWindowsNodeCommandLine', () => {
  it('normalizes bare drive executables and backslashed slot paths across host-op, preflight, launch, and stop shapes', () => {
    const hostOp = orcadWindowsSlotOpCommand(WINDOWS_HOST, SLOT_DIR, 'slot-runtime', [
      'C:\\Users\\alice\\.orca-remote\\orcad-0.1.0+deadbeef'
    ])
    expect(hostOp).not.toContain('\\')
    expect(hostOp).not.toContain('powershell.exe')
    expect(hostOp).toContain(`${orcadWindowsPinnedNodePath(WINDOWS_HOST, BASE_DIR)} `)

    const nodeSlotAnswer = slotRuntimeOutput(
      'C:\\Users\\alice\\.orca-remote\\runtimes\\node-abc\\node.exe',
      'C:\\Users\\alice\\.orca-remote\\orcad-0.1.0+deadbeef\\orcad-server.js'
    )
    const runtime = readWindowsOrcadSlotRuntime(nodeSlotAnswer)
    const entry = readWindowsOrcadSlotEntry(nodeSlotAnswer, WINDOWS_HOST, SLOT_DIR)
    const preflight = orcadWindowsNodeCommandLine(runtime, [
      entry,
      ORCAD_PROFILE_PREFLIGHT_FLAG,
      '1234-nonce',
      'C:\\Users\\alice\\.orca'
    ])
    expect(preflight).toBe(
      'C:/Users/alice/.orca-remote/runtimes/node-abc/node.exe ' +
        'C:/Users/alice/.orca-remote/orcad-0.1.0+deadbeef/orcad-server.js ' +
        `${ORCAD_PROFILE_PREFLIGHT_FLAG} "1234-nonce" C:/Users/alice/.orca`
    )

    // Older host scripts omit the entry marker and fall back to orcad.js.
    const legacyAnswer = slotRuntimeOutput(
      'C:\\Users\\alice\\.orca-remote\\runtimes\\node-abc\\node.exe'
    )
    const legacyEntry = readWindowsOrcadSlotEntry(legacyAnswer, WINDOWS_HOST, SLOT_DIR)
    const legacyPreflight = orcadWindowsNodeCommandLine(readWindowsOrcadSlotRuntime(legacyAnswer), [
      legacyEntry,
      ORCAD_PROFILE_PREFLIGHT_FLAG,
      '1234-nonce'
    ])
    expect(legacyPreflight).toBe(
      'C:/Users/alice/.orca-remote/runtimes/node-abc/node.exe ' +
        'C:/Users/alice/.orca-remote/orcad-0.1.0+deadbeef/orcad.js ' +
        `${ORCAD_PROFILE_PREFLIGHT_FLAG} "1234-nonce"`
    )

    // Ordinary bare Node stays bare even with spaced argv (no extra PowerShell spawn).
    const launch = windowsOrcadLaunchCommand(
      WINDOWS_HOST,
      {
        remoteInstallDir: SLOT_DIR,
        nodePath: runtime,
        fullVersion: '0.1.0+deadbeef',
        userDataDir: 'C:/Users/Alice Smith/.orca',
        bindHost: '127.0.0.1',
        port: 4567,
        activationRoot: BASE_DIR
      },
      runtime,
      entry
    )
    expect(launch).not.toContain('\\')
    expect(launch).not.toContain('powershell.exe')
    expect(launch).toContain(
      'C:/Users/alice/.orca-remote/runtimes/node-abc/node.exe ' +
        'C:/Users/alice/.orca-remote/orcad-0.1.0+deadbeef/orcad-server.js '
    )
    expect(launch).toContain('"ORCA_USER_DATA=C:/Users/Alice Smith/.orca"')

    const stop = orcadWindowsNodeCommandLine(runtime, [
      entry,
      ORCAD_COMPLETE_MANAGED_STOP_FLAG,
      ORCAD_MANAGED_STOP_REQUEST_FILE_FLAG,
      'C:\\Users\\alice\\.orca-remote\\orcad-0.1.0+deadbeef\\.orcad-stop-command-1.json'
    ])
    expect(stop).toBe(
      'C:/Users/alice/.orca-remote/runtimes/node-abc/node.exe ' +
        'C:/Users/alice/.orca-remote/orcad-0.1.0+deadbeef/orcad-server.js ' +
        `${ORCAD_COMPLETE_MANAGED_STOP_FLAG} ${ORCAD_MANAGED_STOP_REQUEST_FILE_FLAG} ` +
        'C:/Users/alice/.orca-remote/orcad-0.1.0+deadbeef/.orcad-stop-command-1.json'
    )
  })

  it('keeps spaced, apostrophe, UNC, and standalone executables on the compact PowerShell wrapper', () => {
    const spaced = orcadWindowsNodeCommandLine('C:\\Users\\Alice Smith\\.orca-remote\\node.exe', [
      'C:\\Users\\Alice Smith\\.orca-remote\\orcad.js',
      '--flag'
    ])
    expect(spaced).toBe(
      'powershell.exe -NoProfile -NonInteractive -Command ' +
        `"& 'C:/Users/Alice Smith/.orca-remote/node.exe' 'C:/Users/Alice Smith/.orca-remote/orcad.js' '--flag'"`
    )
    expect(spaced).not.toContain('-EncodedCommand')

    const apostrophe = orcadWindowsNodeCommandLine("C:\\Users\\Ann O'Lee\\.orca-remote\\node.exe", [
      "C:\\Users\\Ann O'Lee\\.orca-remote\\orcad.js",
      "Ann O'Lee"
    ])
    expect(apostrophe).toBe(
      'powershell.exe -NoProfile -NonInteractive -Command ' +
        `"& 'C:/Users/Ann O''Lee/.orca-remote/node.exe' 'C:/Users/Ann O''Lee/.orca-remote/orcad.js' 'Ann O''Lee'"`
    )

    const unc = orcadWindowsNodeCommandLine('\\\\fileserver\\share\\.orca-remote\\node.exe', [
      '\\\\fileserver\\share\\.orca-remote\\orcad.js',
      '\\\\fileserver\\share',
      'C:\\'
    ])
    expect(unc).toBe(
      'powershell.exe -NoProfile -NonInteractive -Command ' +
        `"& '//fileserver/share/.orca-remote/node.exe' '//fileserver/share/.orca-remote/orcad.js' '//fileserver/share' 'C:/'"`
    )

    // Standalone slot-runtime carries an empty entry and scrubs Bun env vars case-insensitively.
    const standaloneAnswer = slotRuntimeOutput(
      'C:\\Users\\alice\\.orca-remote\\orcad-0.1.0+deadbeef\\ORCAD.EXE',
      ''
    )
    const standaloneRuntime = readWindowsOrcadSlotRuntime(standaloneAnswer)
    const standaloneEntry = readWindowsOrcadSlotEntry(standaloneAnswer, WINDOWS_HOST, SLOT_DIR)
    expect(standaloneEntry).toBe('')
    const standalone = orcadWindowsNodeCommandLine(standaloneRuntime, [
      ...(standaloneEntry ? [standaloneEntry] : []),
      ORCAD_PROFILE_PREFLIGHT_FLAG,
      '1234-nonce'
    ])
    expect(standalone).toBe(
      'powershell.exe -NoProfile -NonInteractive -Command ' +
        `"Remove-Item Env:BUN_BE_BUN,Env:BUN_OPTIONS -ErrorAction SilentlyContinue; & 'C:/Users/alice/.orca-remote/orcad-0.1.0+deadbeef/ORCAD.EXE' '${ORCAD_PROFILE_PREFLIGHT_FLAG}' '1234-nonce'"`
    )
    const uncStandalone = orcadWindowsNodeCommandLine(
      '\\\\fileserver\\share\\orcad-0.1.0\\orcad.exe',
      ['--version']
    )
    expect(uncStandalone).toBe(
      'powershell.exe -NoProfile -NonInteractive -Command ' +
        `"Remove-Item Env:BUN_BE_BUN,Env:BUN_OPTIONS -ErrorAction SilentlyContinue; & '//fileserver/share/orcad-0.1.0/orcad.exe' '--version'"`
    )
    expect(standalone).not.toContain('-EncodedCommand')
  })

  it('avoids rewriting non-path backslashes or non-UNC prefixes and rejects unsupported or NUL inputs', () => {
    // Guards WINDOWS_PATH_ARGUMENT against misclassifying device prefixes or shareless `\\server`
    // as UNC shares (no managed-server caller passes those forms, and we omit `-EncodedCommand`
    // fallbacks so long launch commands stay within the 8,000-char Windows command-line budget).
    const literal = orcadWindowsNodeCommandLine('C:\\Users\\alice\\node.exe', [
      'foo\\bar',
      '--flag=a\\b',
      'C:relative\\path',
      '\\\\?\\C:\\raw',
      '\\\\server'
    ])
    expect(literal).toBe(
      'C:/Users/alice/node.exe "foo\\bar" "--flag=a\\b" "C:relative\\path" "\\\\?\\C:\\raw" "\\\\server"'
    )

    const rejectedCases: [string, string[]][] = [
      ['', ['--flag']],
      ['C:\\Users\\alice\\node.exe\0', ['--flag']],
      ['C:\\Users\\alice\\node.exe', ['arg\0null']],
      ['C:\\Users\\alice\\node.exe', ['C:\\Users\\alice\\file\0name']],
      ['C:\\Users\\alice\\node.exe', ['']],
      ['C:\\Users\\alice\\node.exe', ['trailing\\']],
      ['C:\\Users\\alice\\node.exe', ['%TEMP%']],
      ['C:\\Users\\alice\\node.exe', ['$HOME']],
      ['C:\\Users\\alice\\node.exe', ['a"b']],
      ['C:\\Users\\alice\\node.exe', ['a`b']],
      ['C:\\Users\\alice\\node.exe', ['a\nb']],
      ['C:\\Users\\$alice\\node.exe', ['--flag']]
    ]
    for (const [executable, args] of rejectedCases) {
      expect(() => orcadWindowsNodeCommandLine(executable, args)).toThrow(
        OrcadWindowsCommandLineError
      )
    }
  })
})

describe('installOrcadWindowsHostScript', () => {
  it('uploads and installs after an ordinary script-present miss using forward-slash commands', async () => {
    const { conn, commands, writes } = createFakeWindowsTransport([
      { kind: 'exit', code: 1, stderr: 'Cannot find module' },
      { kind: 'exit', code: 0, stdout: `${ORCAD_WINDOWS_HOST_SCRIPT_PRESENT}\r\n` }
    ])

    await installOrcadWindowsHostScript({ conn, host: WINDOWS_HOST }, BASE_DIR)

    expect(writes).toHaveLength(1)
    expect(commands).toHaveLength(2)
    expect(commands[0]).not.toContain('\\')
    expect(commands[1]).not.toContain('\\')
    expect(commands[0]).toContain(' script-present')
    expect(commands[1]).toContain(' script-install ')
  })

  it('propagates structured script-install exec errors while keeping the generic message for markerless exit 0', async () => {
    const { conn } = createFakeWindowsTransport([
      { kind: 'exit', code: 1, stderr: 'Cannot find module' },
      { kind: 'exit', code: 127, stderr: 'bash: node.exe: command not found' }
    ])

    let caught: unknown
    try {
      await installOrcadWindowsHostScript({ conn, host: WINDOWS_HOST }, BASE_DIR)
    } catch (error) {
      caught = error
    }

    expect(isSshCommandExitError(caught)).toBe(true)
    if (isSshCommandExitError(caught)) {
      expect(caught.exitCode).toBe(127)
      expect(caught.message).toContain('bash: node.exe: command not found')
      expect(caught.message).not.toContain('Could not stage the orcad host script')
    }

    const markerless = createFakeWindowsTransport([
      { kind: 'exit', code: 1, stderr: 'Cannot find module' },
      { kind: 'exit', code: 0, stdout: 'unexpected output\r\n' }
    ])
    await expect(
      installOrcadWindowsHostScript({ conn: markerless.conn, host: WINDOWS_HOST }, BASE_DIR)
    ).rejects.toThrow(`Could not stage the orcad host script at ${BASE_DIR}/`)
  })

  it('propagates cancellation and unconfirmed SSH termination without uploading', async () => {
    const aborted = new AbortController()
    aborted.abort()
    const abortedTransport = createFakeWindowsTransport([])
    await expect(
      installOrcadWindowsHostScript(
        { conn: abortedTransport.conn, host: WINDOWS_HOST, signal: aborted.signal },
        BASE_DIR
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(abortedTransport.writes).toHaveLength(0)

    const connectionError = new Error('connection lost')
    const unconfirmedTransport = createFakeWindowsTransport(
      [{ kind: 'error', error: connectionError }],
      { systemSsh: true }
    )

    let caught: unknown
    try {
      await installOrcadWindowsHostScript(
        { conn: unconfirmedTransport.conn, host: WINDOWS_HOST },
        BASE_DIR
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(connectionError)
    expect(isUnconfirmedSshCommandTermination(caught)).toBe(true)
    expect(unconfirmedTransport.writes).toHaveLength(0)
  })
})
