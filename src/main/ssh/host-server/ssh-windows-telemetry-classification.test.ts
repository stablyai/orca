import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { ReleaseMismatchError } from '../../node-runtime/runtime-archive-download'
import { markSshSessionStartFailure } from '../connection/ssh-session-start-failure'
import {
  hostServerFailureCode,
  reportHostServerSetupError,
  startHostServerDecisionTrace
} from './ssh-host-server-connect-events'
import { OrcadWindowsLaunchRefusedError } from '../../managed-server/install/orcad-remote-launch-windows'
import {
  installOrcadWindowsHostScript,
  OrcadWindowsCommandLineError,
  tagWindowsPreparationError
} from '../../managed-server/install/orcad-remote-windows-node'
import { detectRemoteHostPlatform } from '../remote-host/ssh-remote-platform-detection'
import { getRemoteHostPlatform } from '../remote-host/ssh-remote-platform'
import { track } from '../../telemetry/client'
import { trackSshHostServerEvent } from './ssh-host-server-telemetry'
import * as memo from '../remote-host/ssh-host-platform-memo'
import { resolveOrcadRemoteContext } from '../../managed-server/install/orcad-remote-context'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

function fakeChannel(stdout: string, exitCode = 0): RemoteCommandChannel {
  const raw = Object.assign(new EventEmitter(), {
    stderr: Object.assign(new EventEmitter(), { resume: vi.fn() }),
    stdin: new EventEmitter(),
    close: vi.fn(),
    resume: vi.fn()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the EventEmitter/stream surface used by SSH exec helpers.
  const ch = raw as unknown as RemoteCommandChannel
  setImmediate(() => {
    if (stdout) {
      ch.emit('data', Buffer.from(stdout))
    }
    ch.emit('close', exitCode)
  })
  return ch
}

function fakeTransport(
  onExec: (cmd: string) => RemoteCommandChannel,
  onWrite: () => Promise<void> = async () => {}
): OrcadHostTransport {
  const raw = {
    exec: async (cmd: string) => onExec(cmd),
    execWithClosedStdin: async (cmd: string) => onExec(cmd),
    writeFile: async () => onWrite(),
    uploadFile: async () => {},
    usesSystemSshTransport: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the OrcadHostTransport methods exercised in this test.
  return raw as unknown as OrcadHostTransport
}

describe('Windows SSH telemetry classification and shell evidence', () => {
  it('preserves Windows explicit codes before unavailable classification and unwraps Error.cause up to depth 4', () => {
    expect(hostServerFailureCode(new OrcadWindowsLaunchRefusedError('blocked'))).toBe(
      'windows_launch_refused'
    )
    expect(hostServerFailureCode(new OrcadWindowsCommandLineError('a%b'))).toBe(
      'windows_command_line_unsafe'
    )

    expect(hostServerFailureCode(new ReleaseMismatchError('x'))).toBe('node_download_blocked')
    const abort = Object.assign(new Error('aborted'), {
      name: 'AbortError',
      sshChannelCloseConfirmed: false
    })
    expect(hostServerFailureCode(abort)).toBe('cancelled')
    let node = markSshSessionStartFailure(new Error('failure'))
    let reads = 0
    for (let depth = 1; depth <= 5; depth++) {
      const cause = node
      node = Object.defineProperty(new Error('failure'), 'cause', {
        get() {
          reads++
          return cause
        }
      })
    }
    expect(hostServerFailureCode(node)).toBeNull()
    expect(reads).toBe(4)
    expect(hostServerFailureCode(node.cause)).toBe('ssh_session_start')
    node = new Error('failure')
    node.cause = node
    expect(hostServerFailureCode(node)).toBeNull()
    Object.defineProperty(node, 'cause', {
      get() {
        throw new Error('failure')
      }
    })
    expect(hostServerFailureCode(node)).toBeNull()
    expect(hostServerFailureCode(Object.assign(new Error('failure'), { message: 42 }))).toBeNull()
    expect(
      hostServerFailureCode(
        Object.assign(new Error('constructor'), { code: 'constructor', name: 'constructor' })
      )
    ).toBeNull()

    const prep = tagWindowsPreparationError(new Error('raw'), 'windows_node_prepare')
    expect(hostServerFailureCode(new Error('outer', { cause: prep }))).toBe('windows_node_prepare')
  })

  it('attributes Windows host-script write, exec, and marker failures via WeakMap with unchanged rethrow', async () => {
    const host = getRemoteHostPlatform('win32-x64')
    const writeErr = new Error('write boom')
    const writeTransport = fakeTransport(
      () => fakeChannel('', 1),
      async () => {
        throw writeErr
      }
    )
    let caught: unknown
    try {
      await installOrcadWindowsHostScript({ conn: writeTransport, host }, 'C:/Users/a/.orca')
    } catch (err) {
      caught = err
    }
    expect(caught).toBe(writeErr)
    expect(hostServerFailureCode(caught)).toBe('windows_script_write')

    let execCount = 0
    const execTransport = fakeTransport(() => {
      execCount += 1
      return execCount === 1 ? fakeChannel('', 1) : fakeChannel('nope', 1)
    })
    try {
      await installOrcadWindowsHostScript({ conn: execTransport, host }, 'C:/Users/a/.orca')
    } catch (err) {
      caught = err
    }
    expect(hostServerFailureCode(caught)).toBe('windows_script_exec')

    let markerCount = 0
    const markerTransport = fakeTransport(() => {
      markerCount += 1
      return markerCount === 1 ? fakeChannel('', 1) : fakeChannel('missing-marker', 0)
    })
    try {
      await installOrcadWindowsHostScript({ conn: markerTransport, host }, 'C:/Users/a/.orca')
    } catch (err) {
      caught = err
    }
    expect(hostServerFailureCode(caught)).toBe('windows_script_marker')
  })

  it('captures windows_shell_evidence without mutating constants or retaining failed targets', async () => {
    const mingw = await detectRemoteHostPlatform(
      fakeTransport((cmd) => {
        const token = cmd.match(/(__ORCA_SSH_OUT_[a-f0-9]+__)/u)?.[1]
        const payload = '\n__ORCA_REMOTE_PLATFORM__ MINGW64_NT-10.0 x86_64\n'
        return fakeChannel(token ? `${token}${payload}${token}` : payload, 0)
      })
    )
    expect(mingw?.os).toBe('win32')
    expect(mingw?.windowsShellEvidence).toBe('mingw_msys')
    expect(getRemoteHostPlatform('win32-x64').windowsShellEvidence).toBeUndefined()

    let calls = 0
    const ps = await detectRemoteHostPlatform(
      fakeTransport(() => {
        calls += 1
        return calls === 1
          ? fakeChannel('', 1)
          : fakeChannel('\n__ORCA_REMOTE_PLATFORM__ Windows X64\n', 0)
      })
    )
    expect(ps?.windowsShellEvidence).toBe('powershell_fallback')

    memo.rememberSshHostPlatform('retry', mingw!, null)
    memo.clearSshHostPlatformWindowsShellEvidence('retry')
    for (const id of ['fresh', 'retry']) {
      const target = { id, label: 'win', host: 'test', port: 22, username: 'user' }
      const error = new Error('home')
      const conn = fakeTransport(() => {
        throw error
      })
      const failure = resolveOrcadRemoteContext(target, conn, undefined, ps!)
      await expect(failure).rejects.toBe(error)
      const trace = startHostServerDecisionTrace()
      trace.path = 'deploy'
      reportHostServerSetupError(
        (_, event) => trackSshHostServerEvent(event, memo.knownSshHostPlatform(id)),
        target,
        trace,
        new Error('wrapped', { cause: error })
      )
      expect(track).toHaveBeenCalledWith(
        'ssh_host_server_deploy_failed',
        expect.objectContaining({
          windows_shell_evidence: 'powershell_fallback',
          host_libc: 'none'
        })
      )
      vi.mocked(track).mockClear()
    }
    expect(memo.knownSshHostPlatform('fresh')).toBeNull()
    expect(memo.knownSshHostPlatform('retry')).toEqual({ os: 'win32', arch: 'x64', libc: 'none' })
  })
})
