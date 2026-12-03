import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { isRemoteForegroundEvidence } from '../../../../../shared/terminal/pty/foreground/foreground-process-evidence'
import { admitRemoteForegroundEvidence } from '../../../../../shared/terminal/pty/foreground/remote-foreground-evidence-admission'
import { probePtyRunningWorkWithInspection } from '../../../../../shared/terminal/pty/lifecycle/pty-running-work-probe'
import { runtimeCompatibilityChecks } from '../../rpc/compatibility/runtime-compatibility-cache'
import { stubRuntimeEnvironmentBridge } from '../../rpc/testing/runtime-environment-bridge-fixture'
import { inspectRuntimeTerminalProcess } from './runtime-terminal-process-inspection'

const ENVIRONMENT_ID = 'env-mac-host'
const TERMINAL_HANDLE = 'term-handle-1'
const REMOTE_PTY_ID = toRemoteRuntimePtyId(TERMINAL_HANDLE, ENVIRONMENT_ID)
const AUTHORITY_GENERATION = '8d0d6f2a-6283-4c28-9f16-772b0f21f9a2'
const INCARNATION_ID = '4c19a21f-54d0-4a83-94d5-8c04d31f9e61'
const RUST_SERVER_PATH = resolve(
  __dirname,
  '../../../../../../native/orca-terminal-host/src/server.rs'
)

function stubRemoteInspectResponse(processPayload: unknown): void {
  stubRuntimeEnvironmentBridge({
    call: vi.fn(async (request: { method: string }) => {
      if (request.method === 'status.get') {
        return {
          ok: true,
          result: { runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION }
        }
      }
      if (request.method === 'terminal.inspectProcess') {
        return {
          ok: true,
          result: { process: processPayload }
        }
      }
      throw new Error(`Unexpected RPC method: ${request.method}`)
    })
  })
}

afterEach(() => {
  runtimeCompatibilityChecks.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('inspectRuntimeTerminalProcess with Rust-host payloads', () => {
  it('guards that native/orca-terminal-host inspectProcess emits foregroundProcessEvidence and preserves child-process protection', () => {
    const serverRs = readFileSync(RUST_SERVER_PATH, 'utf8')
    const inspectStart = serverRs.indexOf('fn handle_inspect_process(')
    expect(inspectStart).toBeGreaterThan(-1)
    const inspectBlock = serverRs.slice(
      inspectStart,
      serverRs.indexOf('\nfn get_session(', inspectStart)
    )

    expect(inspectBlock).toContain('"foregroundProcessEvidence"')
    expect(inspectBlock).toContain('obs.has_bg_children || non_shell_fg')
    expect(inspectBlock).toContain('"windows_ssh_foreground_unavailable"')
    expect(inspectBlock).toContain('"childProcessEvidence"')

    expect(serverRs).toContain('"authorityGeneration"')
    expect(serverRs).toContain('"observationEpoch"')
    expect(serverRs).toContain('"capturedAgeMs"')
    expect(serverRs).toContain('"ptyIncarnationId"')
    expect(serverRs).toContain('"shellPid"')
    expect(serverRs).toContain('"shellStartTime"')
    expect(serverRs).toContain('"foregroundPgid"')
  })

  it('treats an idle Rust-host POSIX payload with foregroundProcessEvidence as idle without prompting', async () => {
    const idleRustPayload = {
      foregroundProcess: null,
      hasChildProcesses: false,
      idleShellProven: true,
      runningWork: 'unverifiable',
      foregroundProcessEvidence: {
        authorityGeneration: AUTHORITY_GENERATION,
        observationEpoch: 1,
        capturedAgeMs: 0,
        ptyId: TERMINAL_HANDLE,
        ptyIncarnationId: INCARNATION_ID,
        verdict: 'live',
        processName: null,
        fence: {
          platform: 'posix',
          shellPid: 42103,
          shellStartTime: '1764740000123456',
          tty: 'ttys004',
          foregroundPgid: 42103
        }
      }
    }
    expect(isRemoteForegroundEvidence(idleRustPayload.foregroundProcessEvidence)).toBe(true)
    stubRemoteInspectResponse(idleRustPayload)

    const inspection = await inspectRuntimeTerminalProcess(REMOTE_PTY_ID, {
      scanChildProcesses: true
    })
    expect(inspection).toEqual(idleRustPayload)

    const admitted = admitRemoteForegroundEvidence(inspection.foregroundProcessEvidence, {
      expectedPtyId: TERMINAL_HANDLE,
      expectedIncarnationId: INCARNATION_ID,
      requestStartedAtMonotonic: 100,
      receivedAtMonotonic: 120,
      lastAuthorityGeneration: null,
      lastObservationEpoch: -1
    })
    expect(admitted?.verdict).toBe('live')
    if (admitted?.verdict === 'live') {
      expect(admitted.processName).toBeNull()
    }

    const [probe] = await probePtyRunningWorkWithInspection(
      [REMOTE_PTY_ID],
      { timeoutMs: 4_000 },
      (ptyId) => inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true })
    )
    expect(probe).toEqual({
      ptyId: REMOTE_PTY_ID,
      verdict: 'exited',
      timedOut: false,
      remote: true
    })
  })

  it('keeps prompting when a busy foreground command or shell child runs on the Rust host', async () => {
    const busyRustPayload = {
      foregroundProcess: 'sleep',
      hasChildProcesses: true,
      runningWork: 'unverifiable',
      foregroundProcessEvidence: {
        authorityGeneration: AUTHORITY_GENERATION,
        observationEpoch: 2,
        capturedAgeMs: 0,
        ptyId: TERMINAL_HANDLE,
        ptyIncarnationId: INCARNATION_ID,
        verdict: 'live',
        processName: 'sleep',
        fence: {
          platform: 'posix',
          shellPid: 42103,
          shellStartTime: '1764740000123456',
          tty: 'ttys004',
          foregroundPgid: 42999,
          process: {
            pid: 42999,
            startTime: '1764740005999999'
          }
        }
      }
    }
    expect(isRemoteForegroundEvidence(busyRustPayload.foregroundProcessEvidence)).toBe(true)
    stubRemoteInspectResponse(busyRustPayload)

    const [busyProbe] = await probePtyRunningWorkWithInspection(
      [REMOTE_PTY_ID],
      { timeoutMs: 4_000 },
      (ptyId) => inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true })
    )
    expect(busyProbe).toEqual({
      ptyId: REMOTE_PTY_ID,
      verdict: 'live',
      foregroundProcess: 'sleep',
      timedOut: false,
      remote: true
    })

    // Shell-named foreground leader (e.g. `sh -c 'sleep 30; true'`) still has hasChildProcesses: true.
    const shellChildPayload = {
      foregroundProcess: null,
      hasChildProcesses: true,
      runningWork: 'unverifiable',
      foregroundProcessEvidence: {
        authorityGeneration: AUTHORITY_GENERATION,
        observationEpoch: 3,
        capturedAgeMs: 0,
        ptyId: TERMINAL_HANDLE,
        ptyIncarnationId: INCARNATION_ID,
        verdict: 'live',
        processName: null,
        fence: {
          platform: 'posix',
          shellPid: 42103,
          shellStartTime: '1764740000123456',
          tty: 'ttys004',
          foregroundPgid: 43001
        }
      }
    }
    expect(isRemoteForegroundEvidence(shellChildPayload.foregroundProcessEvidence)).toBe(true)
    stubRemoteInspectResponse(shellChildPayload)

    const [shellChildProbe] = await probePtyRunningWorkWithInspection(
      [REMOTE_PTY_ID],
      { timeoutMs: 4_000 },
      (ptyId) => inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true })
    )
    expect(shellChildProbe).toEqual({
      ptyId: REMOTE_PTY_ID,
      verdict: 'live',
      timedOut: false,
      remote: true
    })
  })

  it('still rejects a real old host omitting foregroundProcessEvidence as old_host unverifiable', async () => {
    stubRemoteInspectResponse({
      foregroundProcess: 'zsh',
      hasChildProcesses: false,
      idleShellProven: true,
      runningWork: 'unverifiable'
    })

    const [probe] = await probePtyRunningWorkWithInspection(
      [REMOTE_PTY_ID],
      { timeoutMs: 4_000 },
      (ptyId) => inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true })
    )
    expect(probe).toEqual({
      ptyId: REMOTE_PTY_ID,
      verdict: 'unverifiable',
      reason: 'old_host',
      timedOut: false,
      remote: true
    })
  })

  it('matches Node Windows idle/busy and exited tombstone Rust-host payloads', async () => {
    const windowsIdlePayload = {
      foregroundProcess: 'pwsh.exe',
      hasChildProcesses: false,
      childProcessEvidence: 'no-children',
      runningWork: 'unverifiable',
      foregroundProcessEvidence: {
        authorityGeneration: AUTHORITY_GENERATION,
        observationEpoch: 4,
        capturedAgeMs: 0,
        ptyId: TERMINAL_HANDLE,
        ptyIncarnationId: INCARNATION_ID,
        verdict: 'unverifiable',
        reason: 'windows_ssh_foreground_unavailable'
      }
    }
    expect(isRemoteForegroundEvidence(windowsIdlePayload.foregroundProcessEvidence)).toBe(true)
    stubRemoteInspectResponse(windowsIdlePayload)

    const [windowsIdleProbe] = await probePtyRunningWorkWithInspection(
      [REMOTE_PTY_ID],
      { timeoutMs: 4_000 },
      (ptyId) => inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true })
    )
    expect(windowsIdleProbe).toEqual({
      ptyId: REMOTE_PTY_ID,
      verdict: 'exited',
      foregroundProcess: 'pwsh.exe',
      timedOut: false,
      remote: true
    })

    const windowsBusyPayload = {
      foregroundProcess: 'ping.exe',
      hasChildProcesses: true,
      childProcessEvidence: 'children',
      runningWork: 'unverifiable',
      foregroundProcessEvidence: {
        authorityGeneration: AUTHORITY_GENERATION,
        observationEpoch: 5,
        capturedAgeMs: 0,
        ptyId: TERMINAL_HANDLE,
        ptyIncarnationId: INCARNATION_ID,
        verdict: 'unverifiable',
        reason: 'windows_ssh_foreground_unavailable'
      }
    }
    stubRemoteInspectResponse(windowsBusyPayload)

    const [windowsBusyProbe] = await probePtyRunningWorkWithInspection(
      [REMOTE_PTY_ID],
      { timeoutMs: 4_000 },
      (ptyId) => inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true })
    )
    expect(windowsBusyProbe).toEqual({
      ptyId: REMOTE_PTY_ID,
      verdict: 'live',
      foregroundProcess: 'ping.exe',
      timedOut: false,
      remote: true
    })

    const exitedPayload = {
      foregroundProcess: null,
      hasChildProcesses: false,
      foregroundProcessEvidence: {
        authorityGeneration: AUTHORITY_GENERATION,
        observationEpoch: 6,
        capturedAgeMs: 0,
        ptyId: TERMINAL_HANDLE,
        ptyIncarnationId: INCARNATION_ID,
        verdict: 'exited',
        reason: 'pty_exit_0'
      }
    }
    expect(isRemoteForegroundEvidence(exitedPayload.foregroundProcessEvidence)).toBe(true)
    stubRemoteInspectResponse(exitedPayload)

    const [exitedProbe] = await probePtyRunningWorkWithInspection(
      [REMOTE_PTY_ID],
      { timeoutMs: 4_000 },
      (ptyId) => inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true })
    )
    expect(exitedProbe).toEqual({
      ptyId: REMOTE_PTY_ID,
      verdict: 'exited',
      timedOut: false,
      remote: true
    })
  })
})
