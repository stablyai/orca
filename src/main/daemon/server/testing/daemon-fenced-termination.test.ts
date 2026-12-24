import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../../providers/routing/daemon-pty-router'
import { DaemonServer } from '../daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonConnectionLostError, DaemonRequestTimeoutError } from '../../protocol/daemon-errors'
import { IDLE_FENCED_TERMINATION_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { createProcessTableSnapshotReader } from '../../../../shared/process-observation/tables/process-snapshot-cache'
import { inspectSpawnFileChildProcessesFromRows } from '../../pty-subprocess/spawn-file-child-processes'
import { observedRunningWork } from '../../terminal-host/terminal-host-running-work'
import { beginTerminalHostFencedTermination } from '../../terminal-host/terminal-host-fenced-termination'
import { handleDaemonFencedTermination } from '../daemon-fenced-termination'
import { ClaimedAgentPtyOwnerRegistry } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import type { AgentSessionOwnerBinding } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'

function createMockSubprocess(): SubprocessHandle {
  let notifyExit: ((code: number) => void) | undefined
  return {
    pid: 999_999_999,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: () => notifyExit?.(0),
    terminateOwnedTree: () => 'unavailable',
    forceKill: vi.fn(() => notifyExit?.(137)),
    signal() {},
    onData() {},
    onExit(callback) {
      notifyExit = callback
    },
    dispose() {}
  }
}

async function startDaemonAdapterHarness(spawnSubprocess: () => SubprocessHandle) {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-fenced-termination-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess,
    hostTerminalLedgerDir: join(dir, 'terminals')
  })
  await server.start()
  return { dir, server, adapter: new DaemonPtyAdapter({ socketPath, tokenPath }) }
}

let harness: Awaited<ReturnType<typeof startDaemonAdapterHarness>> | undefined
afterEach(async () => {
  if (harness) {
    await harness.adapter.disconnectOnly()
    await harness.server.shutdown()
    rmSync(harness.dir, { recursive: true, force: true })
    harness = undefined
  }
})

describe('fenced daemon kill protocol', () => {
  it('advertises idle protection separately from manual fenced termination for older owners', async () => {
    harness = await startDaemonAdapterHarness(() => createMockSubprocess())
    const olderOwner = new DaemonPtyAdapter({
      socketPath: '/unused',
      tokenPath: '/unused',
      protocolVersion: IDLE_FENCED_TERMINATION_PROTOCOL_VERSION - 1
    })
    vi.spyOn(olderOwner, 'listProcesses').mockResolvedValue([
      { id: 'old-pty', incarnationId: 'old', cwd: '', title: 'old' }
    ])
    const router = new DaemonPtyRouter({ current: harness.adapter, legacy: [olderOwner] })
    const current = await router.spawn({ sessionId: 'current-pty', cols: 80, rows: 24 })
    await router.listProcesses()
    expect(router.supportsFencedTermination('old-pty')).toBe(true)
    expect(router.supportsFencedTermination('old-pty', true)).toBe(false)
    expect(router.supportsFencedTermination(current.id, true)).toBe(process.platform !== 'win32')
    olderOwner.dispose()
  })

  it('keeps the terminal open if work starts before an automatic workspace end', async () => {
    const handle = createMockSubprocess()
    harness = await startDaemonAdapterHarness(() => handle)
    const created = await harness.adapter.spawn({ sessionId: 'pty', cols: 80, rows: 24 })
    if (!created.incarnationId) {
      throw new Error('Expected incarnation')
    }
    vi.spyOn(harness.server.host, 'inspectProcess').mockResolvedValue({
      foregroundProcess: 'sleep',
      hasChildProcesses: true,
      runningWork: 'running'
    })
    const request = {
      id: 'pty',
      expectedIncarnationId: created.incarnationId,
      requireNoAgentOwner: true,
      requireUnattached: false
    }
    await expect(harness.adapter.killFenced({ ...request, requireIdle: true })).resolves.toEqual({
      outcome: 'refused',
      reason: process.platform === 'win32' ? 'unsupported' : 'running_work'
    })
    expect(handle.forceKill).not.toHaveBeenCalled()
    await expect(harness.adapter.killFenced(request)).resolves.toEqual({ outcome: 'ended' })
  })

  it('refuses a listed agent owner before inspecting for running work', async () => {
    const handle = createMockSubprocess()
    harness = await startDaemonAdapterHarness(() => handle)
    const created = await harness.adapter.spawn({ sessionId: 'pty', cols: 80, rows: 24 })
    if (!created.incarnationId) {
      throw new Error('Expected incarnation')
    }
    const owners = vi
      .spyOn(ClaimedAgentPtyOwnerRegistry.prototype, 'listForPty')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fence reads only how many owners are listed.
      .mockImplementation((id) => (id === 'pty' ? [{} as AgentSessionOwnerBinding] : []))
    try {
      const inspect = vi.spyOn(harness.server.host, 'inspectProcess').mockResolvedValue({
        foregroundProcess: 'claude',
        hasChildProcesses: true,
        runningWork: 'running'
      })
      await expect(
        harness.adapter.killFenced({
          id: 'pty',
          expectedIncarnationId: created.incarnationId,
          requireNoAgentOwner: true,
          requireUnattached: false,
          requireIdle: true
        })
      ).resolves.toEqual({
        outcome: 'refused',
        reason: process.platform === 'win32' ? 'unsupported' : 'claimed'
      })
      await expect(
        handleDaemonFencedTermination(
          {
            sessionId: 'pty',
            expectedIncarnationId: created.incarnationId,
            requireNoAgentOwner: true,
            requireUnattached: false,
            requireIdle: true
          },
          {
            host: harness.server.host,
            preparations: { cancel: vi.fn() },
            attachments: { clearInput: vi.fn() }
          }
        )
      ).resolves.toEqual({ outcome: 'refused', reason: 'claimed' })
      expect(inspect).not.toHaveBeenCalled()
      expect(handle.forceKill).not.toHaveBeenCalled()
    } finally {
      owners.mockRestore()
    }
  })

  it('requires confirmation for extra processes in an otherwise idle shell launch chain', () => {
    const terminal = { tty: 'ttys001', tpgid: 103, stat: 'S' }
    const login = { ...terminal, pid: 101, ppid: 1, pgid: 101, command: 'login' }
    const wrapper = { ...terminal, pid: 102, ppid: 101, pgid: 102, command: 'wrapper' }
    const shell = { ...terminal, pid: 103, ppid: 101, pgid: 103, command: '-zsh' }
    const teardown = { shellIsRootChild: true }
    expect(inspectSpawnFileChildProcessesFromRows([login, shell], 101, 'zsh', teardown)).toBe(
      'no-children'
    )
    expect(
      inspectSpawnFileChildProcessesFromRows(
        [login, wrapper, { ...shell, ppid: 102 }],
        101,
        'zsh',
        teardown
      )
    ).toBe('unverifiable')
  })

  it('drops an abandoned process inspection before it can start a new capture', async () => {
    harness = await startDaemonAdapterHarness(() => createMockSubprocess())
    const terminal = await harness.adapter.spawn({ sessionId: 'pty', cols: 80, rows: 24 })
    const prior = Promise.withResolvers<string>()
    const capture = vi.fn().mockReturnValueOnce(prior.promise).mockResolvedValue('new')
    const reader = createProcessTableSnapshotReader({ runPs: capture, now: () => 100 })
    const previous = reader.getSnapshot()
    const admitted = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<void>()
    vi.spyOn(harness.server.host, 'inspectProcess').mockImplementation(async (_id, options) => {
      admitted.resolve()
      try {
        await reader.getSnapshotWithAge(101, options?.signal)
        return { foregroundProcess: null, hasChildProcesses: true }
      } finally {
        finished.resolve()
      }
    })
    const abort = new AbortController()
    const inspection = harness.adapter.inspectProcess('pty', {
      expectedIncarnationId: terminal.incarnationId,
      runningWorkSinceMs: 101,
      signal: abort.signal
    })
    await Promise.race([admitted.promise, inspection])
    abort.abort()
    await expect(inspection).rejects.toThrow('client_disconnected')
    await harness.adapter.listProcesses()
    prior.resolve('old')
    await previous
    await finished.promise
    expect(capture).toHaveBeenCalledOnce()
  })

  it('keeps Windows shells uncertifiable for automatic idle end while still reporting visible work', () => {
    const windowsEvidence = {
      authorityGeneration: 'gen-1',
      observationEpoch: 1,
      capturedAgeMs: 0,
      ptyId: 'pty',
      ptyIncarnationId: 'inc-1',
      verdict: 'unverifiable' as const,
      reason: 'windows_ssh_foreground_unavailable'
    }
    expect(
      observedRunningWork(
        {
          foregroundProcess: null,
          hasChildProcesses: false,
          childProcessEvidence: 'no-children',
          foregroundProcessEvidence: windowsEvidence
        },
        'inc-1',
        true,
        () => false,
        'idle'
      )
    ).toBe('unverifiable')
    expect(
      observedRunningWork(
        {
          foregroundProcess: null,
          hasChildProcesses: true,
          childProcessEvidence: 'children',
          foregroundProcessEvidence: windowsEvidence
        },
        'inc-1',
        true,
        () => false,
        'idle'
      )
    ).toBe('running')
    expect(
      observedRunningWork(
        {
          foregroundProcess: null,
          hasChildProcesses: false,
          childProcessEvidence: 'no-children',
          foregroundProcessEvidence: { ...windowsEvidence, verdict: 'exited', reason: 'pty_exit_0' }
        },
        'inc-1',
        true,
        () => false,
        'idle'
      )
    ).toBe('idle')
  })

  it('blocks automatic idle end on Windows client-side for surviving v67 daemons and server-side on direct RPCs', async () => {
    const handle = createMockSubprocess()
    harness = await startDaemonAdapterHarness(() => handle)
    const created = await harness.adapter.spawn({ sessionId: 'pty', cols: 80, rows: 24 })
    if (!created.incarnationId) {
      throw new Error('Expected incarnation')
    }
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const inspectSpy = vi.spyOn(harness.server.host, 'inspectProcess').mockResolvedValue({
        foregroundProcess: null,
        hasChildProcesses: false,
        childProcessEvidence: 'no-children',
        runningWork: 'idle',
        foregroundProcessEvidence: {
          authorityGeneration: 'gen-1',
          observationEpoch: 1,
          capturedAgeMs: 0,
          ptyId: 'pty',
          ptyIncarnationId: created.incarnationId,
          verdict: 'unverifiable',
          reason: 'windows_ssh_foreground_unavailable'
        }
      })
      // Client adapter refuses requireIdle before RPC so a surviving unpatched v67 daemon is never trusted.
      expect(harness.adapter.supportsFencedTermination('pty')).toBe(true)
      expect(harness.adapter.supportsFencedTermination('pty', true)).toBe(false)
      await expect(
        harness.adapter.inspectProcess('pty', {
          expectedIncarnationId: created.incarnationId,
          runningWorkSinceMs: 100
        })
      ).resolves.toMatchObject({ runningWork: 'unverifiable' })
      inspectSpy.mockClear()
      const request = {
        id: 'pty',
        expectedIncarnationId: created.incarnationId,
        requireNoAgentOwner: true,
        requireUnattached: false
      }
      await expect(harness.adapter.killFenced({ ...request, requireIdle: true })).resolves.toEqual({
        outcome: 'refused',
        reason: 'unsupported'
      })
      expect(inspectSpy).not.toHaveBeenCalled()
      expect(handle.forceKill).not.toHaveBeenCalled()

      // Direct daemon RPC also refuses before reaching beginTerminalHostFencedTermination or clearing input.
      const cancelPreparation = vi.fn()
      const clearInput = vi.fn()
      const session = harness.server.host.fencedTerminationState.sessions.get('pty')
      if (!session) {
        throw new Error('Expected session')
      }
      const activitySpy = vi.spyOn(session, 'getCommandActivity').mockReturnValue('idle')
      await expect(
        handleDaemonFencedTermination(
          {
            sessionId: 'pty',
            expectedIncarnationId: created.incarnationId,
            requireNoAgentOwner: true,
            requireUnattached: false,
            requireIdle: true
          },
          {
            host: harness.server.host,
            preparations: { cancel: cancelPreparation },
            attachments: { clearInput }
          }
        )
      ).resolves.toEqual({ outcome: 'refused', reason: 'unverifiable', cause: 'check_failed' })
      expect(activitySpy).not.toHaveBeenCalled()
      expect(cancelPreparation).not.toHaveBeenCalled()
      expect(clearInput).not.toHaveBeenCalled()
      expect(handle.forceKill).not.toHaveBeenCalled()

      // Confirmed termination without requireIdle still terminates the session on Windows.
      await expect(harness.adapter.killFenced(request)).resolves.toEqual({ outcome: 'ended' })
    } finally {
      if (platformDescriptor) {
        Object.defineProperty(process, 'platform', platformDescriptor)
      }
    }
  })

  it('refuses beginTerminalHostFencedTermination with requireIdle when no OS idle guard is provided', async () => {
    const handle = createMockSubprocess()
    harness = await startDaemonAdapterHarness(() => handle)
    const created = await harness.adapter.spawn({ sessionId: 'pty', cols: 80, rows: 24 })
    if (!created.incarnationId) {
      throw new Error('Expected incarnation')
    }
    const state = harness.server.host.fencedTerminationState
    const session = state.sessions.get('pty')
    if (!session) {
      throw new Error('Expected session')
    }
    vi.spyOn(session, 'getCommandActivity').mockReturnValue('idle')
    const kill = vi.fn(async () => {})
    const result = beginTerminalHostFencedTermination(
      {
        id: 'pty',
        expectedIncarnationId: created.incarnationId,
        requireNoAgentOwner: true,
        requireUnattached: false,
        requireIdle: true
      },
      { ...state, kill }
    )
    expect(result).toEqual({
      accepted: false,
      result: { outcome: 'refused', reason: 'unverifiable', cause: 'check_failed' }
    })
    expect(kill).not.toHaveBeenCalled()
  })

  it('distinguishes still_running, explicit daemon error replies, timeouts/socket loss, and post-ended adapter errors on unverifiable outcomes', async () => {
    const handle = createMockSubprocess()
    harness = await startDaemonAdapterHarness(() => handle)
    const created = await harness.adapter.spawn({ sessionId: 'pty', cols: 80, rows: 24 })
    if (!created.incarnationId) {
      throw new Error('Expected incarnation')
    }
    const request = {
      id: 'pty',
      expectedIncarnationId: created.incarnationId,
      requireNoAgentOwner: false,
      requireUnattached: false
    }

    const session = harness.server.host.fencedTerminationState.sessions.get('pty')
    if (!session) {
      throw new Error('Expected session')
    }
    const stubbornResult = beginTerminalHostFencedTermination(request, {
      ...harness.server.host.fencedTerminationState,
      kill: async () => {}
    })
    expect(stubbornResult.accepted).toBe(true)
    if (stubbornResult.accepted) {
      await expect(stubbornResult.completion).resolves.toEqual({
        outcome: 'refused',
        reason: 'unverifiable',
        cause: 'still_running'
      })
    }

    // Explicit { ok: false, error } RPC reply from a throwing route -> not_confirmed.
    const stateDesc = Object.getOwnPropertyDescriptor(harness.server.host, 'fencedTerminationState')
    Object.defineProperty(harness.server.host, 'fencedTerminationState', {
      configurable: true,
      get() {
        throw new Error('route boom')
      }
    })
    try {
      await expect(harness.adapter.killFenced(request)).resolves.toEqual({
        outcome: 'refused',
        reason: 'unverifiable',
        cause: 'not_confirmed'
      })
    } finally {
      if (stateDesc) {
        Object.defineProperty(harness.server.host, 'fencedTerminationState', stateDesc)
      }
    }

    // Timeout and lost connection -> host_no_answer.
    const timeoutSpy = vi
      .spyOn(DaemonClient.prototype, 'request')
      .mockRejectedValueOnce(new DaemonRequestTimeoutError('Request kill timed out'))
    await expect(harness.adapter.killFenced(request)).resolves.toEqual({
      outcome: 'refused',
      reason: 'unverifiable',
      cause: 'host_no_answer'
    })
    timeoutSpy.mockRestore()

    const noAnswerSpy = vi
      .spyOn(DaemonClient.prototype, 'request')
      .mockRejectedValueOnce(new DaemonConnectionLostError('Connection lost'))
    await expect(harness.adapter.killFenced(request)).resolves.toEqual({
      outcome: 'refused',
      reason: 'unverifiable',
      cause: 'host_no_answer'
    })
    noAnswerSpy.mockRestore()

    class FailingCleanupAdapter extends DaemonPtyAdapter {
      protected override async completeShutdownWithHistoryLock(): Promise<void> {
        throw new Error('local cleanup failed')
      }
    }
    const failingAdapter = new FailingCleanupAdapter({
      socketPath: getDaemonSocketPath(harness.dir),
      tokenPath: join(harness.dir, 'test.token')
    })
    try {
      await failingAdapter.listProcesses()
      const answeredEndedSpy = vi
        .spyOn(DaemonClient.prototype, 'request')
        .mockResolvedValueOnce({ outcome: 'ended' })
      try {
        await expect(failingAdapter.killFenced(request)).resolves.toEqual({
          outcome: 'refused',
          reason: 'unverifiable',
          cause: 'not_confirmed'
        })
      } finally {
        answeredEndedSpy.mockRestore()
      }
    } finally {
      await failingAdapter.disconnectOnly()
    }
  })
})
