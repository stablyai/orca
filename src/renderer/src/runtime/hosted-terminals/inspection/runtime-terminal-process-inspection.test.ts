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

function stubRemoteInspectResponse(
  processPayload: unknown,
  options?: { requireExpectedIncarnationId?: string }
): void {
  stubRuntimeEnvironmentBridge({
    call: vi.fn(
      async (request: { method: string; params?: { expectedIncarnationId?: string } }) => {
        if (request.method === 'status.get') {
          return {
            ok: true,
            result: { runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION }
          }
        }
        if (request.method === 'terminal.inspectProcess') {
          if (
            options?.requireExpectedIncarnationId &&
            request.params?.expectedIncarnationId !== options.requireExpectedIncarnationId
          ) {
            return {
              ok: false,
              error: { code: 'terminal_gone', message: `Session ${TERMINAL_HANDLE} not found` }
            }
          }
          return {
            ok: true,
            result: { process: processPayload }
          }
        }
        throw new Error(`Unexpected RPC method: ${request.method}`)
      }
    )
  })
}

afterEach(() => {
  runtimeCompatibilityChecks.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('inspectRuntimeTerminalProcess with Rust-host payloads', () => {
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

  it('admits an exited tombstone payload when expectedIncarnationId matches', async () => {
    const exitedPayload = {
      foregroundProcess: null,
      hasChildProcesses: false,
      foregroundProcessEvidence: {
        authorityGeneration: AUTHORITY_GENERATION,
        observationEpoch: 4,
        capturedAgeMs: 0,
        ptyId: TERMINAL_HANDLE,
        ptyIncarnationId: INCARNATION_ID,
        verdict: 'exited',
        reason: 'pty_exit_0'
      }
    }
    expect(isRemoteForegroundEvidence(exitedPayload.foregroundProcessEvidence)).toBe(true)
    stubRemoteInspectResponse(exitedPayload, { requireExpectedIncarnationId: INCARNATION_ID })

    const [exitedProbe] = await probePtyRunningWorkWithInspection(
      [REMOTE_PTY_ID],
      { timeoutMs: 4_000 },
      (ptyId) =>
        inspectRuntimeTerminalProcess(ptyId, {
          scanChildProcesses: true,
          expectedIncarnationId: INCARNATION_ID
        })
    )
    expect(exitedProbe).toEqual({
      ptyId: REMOTE_PTY_ID,
      verdict: 'exited',
      timedOut: false,
      remote: true
    })
  })
})
