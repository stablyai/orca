import { describe, expect, it, vi } from 'vitest'
import { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../lifecycle/workspace-lifecycle-commands'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import type { WorkspaceSleepTarget } from '#shared/workspace/lifecycle/workspace-sleep'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { RuntimeRpcCallQueueOverloadError } from '#shared/remote-runtime/rpc/runtime-rpc-call-queue'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'
import type { WorkspaceSleepRuntime } from './workspace-sleep-runtime'

const A = 'repo-1::/a'
const ENV = 'repo-env::/e'

function deferred() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const self = { kind: 'self' as const }
const target = (worktreeId: string): WorkspaceSleepTarget => ({
  worktreeId,
  terminalHost: worktreeId === ENV ? { kind: 'environment', environmentId: 'env-1' } : self,
  chatHosts: []
})

describe('WorkspaceSleepCoordinator hostGone', () => {
  async function envSleepCoordinator(opts: {
    terminalError: Error | null
    chatError?: Error | null
    localTerminalError?: Error | null
    localUnverified?: boolean
    chatResult?: unknown
    environmentId?: string
    unverifiedTerminal?: boolean
    refusalMessage?: string
    refusedMethod?: 'terminal.sleep' | 'agentSession.sleepWorkspace'
    legacy?: 'liveThenLost' | 'live' | 'silent' | 'timeout' | 'overloaded'
    suspendError?: Error
    skipSuspend?: boolean
    listed?: () => void
  }) {
    const { WorkspaceSleepCoordinator } = await import('./workspace-sleep-runtime')
    const lifecycle = new WorkspaceLifecycleQueue()
    const events: string[] = []
    const notices: { phase: string; slept?: boolean }[] = []
    let suspended = false
    const environmentId = opts.environmentId ?? 'env-1'
    const envTarget: WorkspaceSleepTarget = {
      worktreeId: ENV,
      terminalHost: { kind: 'environment', environmentId },
      chatHosts: [{ kind: 'environment', environmentId }]
    }
    const platform: WorkspaceSleepPlatform = {
      callEnvironment: async (_environmentId, method) => {
        events.push(`rpc:${method}`)
        if (method === opts.refusedMethod) {
          return {
            id: 'rpc',
            ok: false,
            error: { code: 'runtime_unavailable', message: opts.refusalMessage ?? 'updating' }
          }
        }
        if (opts.legacy && method === 'terminal.sleep') {
          return {
            id: 'rpc',
            ok: false,
            error: { code: 'method_not_found', message: 'older host' }
          }
        }
        if (
          opts.legacy === 'liveThenLost' &&
          events.filter((e) => e === 'rpc:terminal.stop').length > 1 &&
          method.startsWith('terminal.')
        ) {
          throw new Error('disconnect')
        }
        if (opts.unverifiedTerminal && method === 'terminal.sleep') {
          return {
            id: 'rpc',
            ok: true,
            result: {
              stopped: 0,
              stoppedPtyIds: [],
              livePtyIds: ['live'],
              postStopVerified: false,
              postStopFailure: 'terminal_liveness_unavailable'
            },
            _meta: { runtimeId: 'env-1' }
          }
        }
        if (opts.legacy && method === 'terminal.list') {
          opts.listed?.()
          if (opts.legacy === 'silent') {
            throw new Error('disconnect')
          }
          if (opts.legacy === 'overloaded') {
            throw new RuntimeRpcCallQueueOverloadError('global')
          }
          if (opts.legacy === 'timeout') {
            throw new RemoteRuntimeClientError('runtime_timeout', 'timed out')
          }
          return {
            id: 'rpc',
            ok: true,
            result: {
              terminals: [{ connected: true, ptyId: 'live' }],
              totalCount: 1,
              truncated: false
            },
            _meta: { runtimeId: 'env-1' }
          }
        }
        if (method === 'terminal.sleep' && opts.terminalError) {
          throw opts.terminalError
        }
        if (method === 'agentSession.sleepWorkspace' && opts.chatError) {
          throw opts.chatError
        }
        return {
          id: 'rpc',
          ok: true,
          result:
            method === 'agentSession.sleepWorkspace'
              ? (opts.chatResult ?? { stoppedSessionIds: [] })
              : { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true },
          _meta: { runtimeId: 'env-1' }
        }
      },
      ownsVm: () => true,
      readVm: (id) => ({
        id: 'vm',
        runtimeEnvironmentId: id === ENV ? environmentId : undefined,
        status: suspended ? 'suspended' : 'running'
      }),
      suspendVm: async (worktreeId) => {
        if (opts.suspendError) {
          throw opts.suspendError
        }
        suspended = !opts.skipSuspend
        events.push(`suspend:${worktreeId}`)
      },
      acceptWake: () => ({ sshHeld: false, sshUserDisconnects: 0 }),
      resumeVm: async () => null
    }
    const runtime: WorkspaceSleepRuntime = {
      parts: {
        chatHost: {
          ensureStructuredAgentSessionHost: async () => {}
        },
        catalog: {
          listRepos: () => [
            {
              id: 'repo-env',
              connectionId: null,
              executionHostId: toRuntimeExecutionHostId(environmentId)
            }
          ],
          showManagedWorktree: async (selector) => ({ id: selector.slice(3), repoId: 'repo-env' })
        },
        workspaces: {
          workspaceLifecycle: lifecycle,
          workspaceSleepPlatform: platform,
          notifyWorkspaceSleep: (notice) => {
            notices.push({
              phase: notice.phase,
              ...(notice.phase === 'ended' ? { slept: notice.slept } : {})
            })
          }
        },
        queries: {
          listTerminals: async () => {
            if (opts.terminalError) {
              throw opts.terminalError
            }
            return []
          }
        }
      }
    }
    return {
      sleeps: new WorkspaceSleepCoordinator(runtime, {
        stops: {
          sleepTerminalsForWorktree: async () => {
            if (opts.localUnverified) {
              return {
                stopped: 1,
                stoppedPtyIds: ['pty'],
                livePtyIds: [],
                postStopVerified: false,
                postStopFailure: 'terminal_liveness_unavailable'
              }
            }
            if (opts.localTerminalError) {
              throw opts.localTerminalError
            }
            return { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true }
          }
        },
        resume: {
          wakeRecordsForWorktree: () => [],
          resumeSleptWorkspaceAgents: async (worktreeId) => {
            events.push(`wake:${worktreeId}`)
          },
          wakeWindowHibernatedAgents: () => {}
        },
        restoredPanes: { ensureRestoredPaneStarted: async () => null }
      }),
      lifecycle,
      envTarget,
      events,
      notices,
      platform
    }
  }

  it('keeps default sleep fail-closed on lost contact, then suspends VM and clears queue pause with hostGone', async () => {
    const { sleeps, lifecycle, envTarget, events, notices } = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      chatError: new Error('disconnect')
    })

    const [defaultOutcome] = await sleeps.sleep({ targets: [envTarget], markChatsAsleep: true })
    expect(defaultOutcome).toMatchObject({
      worktreeId: ENV,
      failure: 'disconnect',
      chatFailed: true
    })
    expect(events).not.toContain(`suspend:${ENV}`)
    expect(notices.filter((n) => n.phase === 'ended')).toEqual([{ phase: 'ended', slept: false }])
    expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('runtime:env-1', ENV)])

    const wakeAfterPause = sleeps.wake(ENV)
    events.length = 0
    const [forcedOutcome] = await sleeps.sleep({
      targets: [envTarget],
      markChatsAsleep: true,
      hostGone: true
    })
    await wakeAfterPause

    expect(forcedOutcome).toEqual({
      worktreeId: ENV,
      chatFailed: false,
      receipts: []
    })
    expect(events).toEqual([
      'rpc:terminal.sleep',
      'rpc:agentSession.sleepWorkspace',
      `suspend:${ENV}`,
      `wake:${ENV}`
    ])
    expect(notices.filter((n) => n.phase === 'ended')).toEqual([
      { phase: 'ended', slept: false },
      { phase: 'ended', slept: true }
    ])
    expect(lifecycle.pausedKeys()).toEqual([])
  })

  it('distinguishes legacy live work from lost contact when only the transport failure is waived', async () => {
    for (const legacy of ['silent', 'live', 'overloaded'] as const) {
      const firstList = deferred()
      const { sleeps, events, notices } = await envSleepCoordinator({
        terminalError: null,
        legacy,
        listed: firstList.resolve
      })
      await import('./workspace-sleep-execution')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const result = sleeps.sleep({ targets: [target(ENV)], hostGone: true })
        await firstList.promise
        await vi.advanceTimersByTimeAsync(16000)
        const [outcome] = await result
        if (legacy !== 'silent') {
          expect(outcome?.failure).toBe('terminal_worktree_sleep_legacy_unverified')
          expect(events).not.toContain(`suspend:${ENV}`)
        } else {
          expect(outcome?.failure).toBeUndefined()
          expect(events).toContain(`suspend:${ENV}`)
        }
        expect(notices.at(-1)).toEqual({ phase: 'ended', slept: legacy === 'silent' })
      } finally {
        vi.useRealTimers()
      }
    }
  })

  it('holds ordinary sleep after contact drops while stopping a discovered legacy PTY', async () => {
    const environmentId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'env-1',
      hostEnvironmentId: 'wsl'
    })
    const key = workspaceLifecycleKey(toRuntimeExecutionHostId(environmentId), ENV)
    const firstList = deferred()
    const { sleeps, lifecycle, envTarget, events, platform } = await envSleepCoordinator({
      terminalError: null,
      environmentId,
      legacy: 'liveThenLost',
      listed: firstList.resolve
    })
    await import('./workspace-sleep-execution')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const pending = sleeps.sleep({ targets: [envTarget] })
      await firstList.promise
      await vi.advanceTimersByTimeAsync(16000)
      expect((await pending)[0]?.failure).toBe('terminal_worktree_sleep_legacy_unverified')
      expect(events.slice(0, 4)).toEqual([
        'rpc:terminal.sleep',
        'rpc:terminal.stop',
        'rpc:terminal.list',
        'rpc:terminal.stop'
      ])
      expect(lifecycle.pausedKeys()).toEqual([key])

      const observe = vi
        .spyOn(platform, 'callEnvironment')
        .mockRejectedValueOnce(new RemoteRuntimeClientError('runtime_timeout', 'timed out'))
        .mockResolvedValueOnce({
          id: 'terminal.list',
          ok: false,
          error: { code: 'remote_runtime_unavailable', message: 'relay offline' }
        })
        .mockResolvedValueOnce({
          id: 'terminal.list',
          ok: false,
          error: {
            code: 'unauthorized',
            message: 'pairing revoked',
            data: { relayedPairingRefused: true }
          }
        })
        .mockResolvedValueOnce({
          id: 'rpc',
          ok: false,
          error: { code: 'runtime_unavailable', message: 'updating' }
        })
      const wake = sleeps.wake(ENV)
      await vi.advanceTimersByTimeAsync(0)
      expect(observe).toHaveBeenCalledWith(
        environmentId,
        'terminal.list',
        expect.anything(),
        expect.any(Number)
      )
      // Neither a transport timeout nor locally synthesized relay errors count as a reply.
      for (const failure of ['timeout', 'offline', 'pairing revoked']) {
        expect(events, failure).not.toContain(`wake:${ENV}`)
        expect(lifecycle.pausedKeys()).toEqual([key])
        await vi.advanceTimersByTimeAsync(5000)
      }
      await wake
      expect(events).toContain(`wake:${ENV}`)
      expect(lifecycle.pausedKeys()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not waive a paired server reporting unavailable post-stop liveness', async () => {
    const { sleeps, lifecycle, envTarget, events, notices } = await envSleepCoordinator({
      terminalError: null,
      unverifiedTerminal: true
    })
    const [outcome] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(outcome?.failure).toBe('terminal_liveness_unavailable')
    expect(events).not.toContain(`suspend:${ENV}`)
    expect(notices.at(-1)).toEqual({ phase: 'ended', slept: false })
    expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('runtime:env-1', ENV)])
  })

  it.each(['terminal.sleep', 'agentSession.sleepWorkspace'] as const)(
    'does not waive a runtime_unavailable refusal for %s',
    async (refusedMethod) => {
      const { sleeps, envTarget, events, notices } = await envSleepCoordinator({
        terminalError: null,
        refusedMethod
      })
      const [outcome] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
      if (refusedMethod === 'terminal.sleep') {
        expect(outcome?.failure).toBe('updating')
      } else {
        expect(outcome?.chatFailed).toBe(true)
      }
      expect(events).not.toContain(`suspend:${ENV}`)
      expect(notices.at(-1)).toEqual({ phase: 'ended', slept: false })
    }
  )

  it('keeps an unconfirmed stop on hold when local environment lookup fails', async () => {
    const { sleeps, envTarget, events, notices, lifecycle } = await envSleepCoordinator({
      terminalError: new Error('Environment store worker exited (1)')
    })
    const [outcome] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(outcome?.failure).toBe('Environment store worker exited (1)')
    expect(events).not.toContain(`suspend:${ENV}`)
    expect(notices.at(-1)).toEqual({ phase: 'ended', slept: false })
    expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('runtime:env-1', ENV)])
  })

  it('never treats manual disconnects as evidence of lost contact', async () => {
    const disconnected = new RemoteRuntimeClientError(
      'runtime_manually_disconnected',
      'offline by choice'
    )
    const { sleeps, envTarget, events, notices } = await envSleepCoordinator({
      terminalError: disconnected,
      chatError: disconnected
    })
    const [outcome] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(events).toContain('rpc:terminal.sleep')
    expect(events).toContain('rpc:agentSession.sleepWorkspace')
    expect(events).not.toContain(`suspend:${ENV}`)
    expect(notices.at(-1)).toEqual({ phase: 'ended', slept: false })
    expect(outcome?.chatFailed).toBe(true)
  })

  it('keeps a skipped suspend and a reopened workspace from claiming recovery', async () => {
    const { sleeps, envTarget, notices } = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      skipSuspend: true
    })
    const [skipped] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(skipped?.vmSuspendFailure).toBe('workspace_vm_suspend_unconfirmed')
    expect(notices.at(-1)).toEqual({ phase: 'ended', slept: false })
    const pending = sleeps.sleep({ targets: [envTarget], hostGone: true })
    sleeps.noteReopened(ENV)
    expect((await pending)[0]?.failure).toBe('workspace_reopened')
    expect(notices.at(-1)).toEqual({ phase: 'ended', slept: false })
  })

  it.each([true, false])(
    'keeps a coded refusal or another silent chat host blocking (coded=%s)',
    async (coded) => {
      const chatError = coded
        ? Object.assign(new Error('busy'), { code: 'busy' })
        : new Error('disconnect')
      const { sleeps, events, notices, envTarget, lifecycle } = await envSleepCoordinator({
        terminalError: new Error('disconnect'),
        chatError
      })
      if (!coded) {
        envTarget.chatHosts.push({ kind: 'environment', environmentId: 'env-2' })
      }
      const [result] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
      expect(result?.chatFailed).toBe(true)
      expect(events).not.toContain(`suspend:${ENV}`)
      expect(notices.at(-1)).toEqual({ phase: 'ended', slept: false })
      expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('runtime:env-1', ENV)])
    }
  )

  it('still stops terminals and chats on ordinary sleep when the VM store cannot be read', async () => {
    const { sleeps, envTarget, platform, events } = await envSleepCoordinator({
      terminalError: null
    })
    platform.readVm = () => {
      throw new Error('unreadable VM store')
    }
    platform.suspendVm = async () => {
      throw new Error('unreadable VM store')
    }
    const [result] = await sleeps.sleep({ targets: [envTarget] })
    expect(events).toContain('rpc:terminal.sleep')
    expect(events).toContain('rpc:agentSession.sleepWorkspace')
    expect(result?.vmSuspendFailure).toBe('unreadable VM store')
    await expect(sleeps.sleep({ targets: [envTarget], hostGone: true })).rejects.toThrow(
      'unreadable VM store'
    )
  })

  it('retains known chat stops on a partial failure without suspending', async () => {
    const { sleeps, envTarget, events } = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      chatResult: {
        stoppedSessionIds: ['a'],
        failures: [{ sessionId: 'b', reason: 'stop-unverifiable' }]
      }
    })
    const [result] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(result?.chatFailed).toBe(true)
    expect(result?.receipts).toMatchObject([{ stoppedSessionIds: ['a'] }])
    expect(events).not.toContain(`suspend:${ENV}`)
  })

  it.each([
    { stoppedSessionIds: [null] },
    { stoppedSessionIds: [], failures: null },
    { stoppedSessionIds: [], unprovenSessionIds: [null] }
  ])('keeps malformed chat receipts blocking recovery (%j)', async (chatResult) => {
    const { sleeps, envTarget, events } = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      chatResult
    })
    const [result] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(result?.chatFailed).toBe(true)
    expect(events).not.toContain(`suspend:${ENV}`)
  })

  it('checks the same environment after waiting for an in-flight wake', async () => {
    const { sleeps, envTarget, platform, events, lifecycle } = await envSleepCoordinator({
      terminalError: new Error('disconnect')
    })
    await sleeps.sleep({ targets: [envTarget] })
    events.length = 0
    const wake = deferred()
    platform.resumeVm = async () => {
      await wake.promise
      platform.readVm = () => ({ id: 'vm', runtimeEnvironmentId: 'env-2', status: 'running' })
      return null
    }
    const waking = sleeps.wakeVm(ENV)
    const retry = sleeps.sleep({ targets: [envTarget], hostGone: true })
    await flush()
    wake.resolve()
    await waking
    expect((await retry)[0]?.failure).toBe('workspace_vm_changed')
    expect(events).toEqual([])
    expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('runtime:env-1', ENV)])
  })

  it('keeps a local stop receipt with unavailable post-stop liveness on hold', async () => {
    const { sleeps, events, lifecycle } = await envSleepCoordinator({
      terminalError: null,
      localUnverified: true
    })
    const [outcome] = await sleeps.sleep({ targets: [target(A)], hostGone: true })
    expect(outcome?.failure).toBe('terminal_liveness_unavailable')
    expect(events).not.toContain(`suspend:${A}`)
    expect(lifecycle.pausedKeys()).toHaveLength(1)
  })

  it('does not waive silence from chats when the terminal host answered', async () => {
    const { sleeps, envTarget, events, lifecycle } = await envSleepCoordinator({
      terminalError: null,
      chatError: new Error('disconnect')
    })
    const [result] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(result?.chatFailed).toBe(true)
    expect(events).not.toContain(`suspend:${ENV}`)
    expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('runtime:env-1', ENV)])
  })

  it('refuses an unrelated terminal host before stopping any work', async () => {
    const { sleeps, envTarget, events } = await envSleepCoordinator({
      terminalError: new Error('disconnect')
    })
    const wrong = {
      ...envTarget,
      terminalHost: { kind: 'environment', environmentId: 'env-2' } as const
    }
    await expect(sleeps.sleep({ targets: [wrong], hostGone: true })).rejects.toThrow(
      'workspace_vm_changed'
    )
    expect(events).toEqual([])
  })

  it('uses the matching catalog and recipe VM host for an explicit single-worktree recovery', async () => {
    const { sleeps, envTarget, events, lifecycle } = await envSleepCoordinator({
      terminalError: new Error('disconnect')
    })
    await sleeps.sleep({ targets: [envTarget] })
    events.length = 0
    const recovered = await sleeps.sleepOwnWorktree(ENV, { hostGone: true })
    expect(recovered).toMatchObject({
      worktreeId: ENV,
      chatFailed: false,
      receipts: [{ stoppedSessionIds: [] }]
    })
    expect(events).toEqual([
      'rpc:terminal.sleep',
      'rpc:agentSession.sleepWorkspace',
      `suspend:${ENV}`
    ])
    expect(lifecycle.pausedKeys()).toEqual([])
  })

  it('rejects an empty-message refusal instead of reporting recovery to the caller', async () => {
    const { sleeps, events, notices } = await envSleepCoordinator({
      terminalError: null,
      refusedMethod: 'terminal.sleep',
      refusalMessage: ''
    })
    await expect(sleeps.sleepOwnWorktree(ENV, { hostGone: true })).rejects.toThrow(
      'workspace_sleep_failed'
    )
    expect(events).not.toContain(`suspend:${ENV}`)
    expect(notices).toContainEqual({ phase: 'ended', slept: false })
  })

  it('never routes an explicit single-worktree recovery to a different pairing', async () => {
    const { sleeps, platform, events } = await envSleepCoordinator({ terminalError: null })
    platform.readVm = () => ({ id: 'vm', runtimeEnvironmentId: 'another', status: 'running' })
    await expect(sleeps.sleepOwnWorktree(ENV, { hostGone: true })).rejects.toThrow(
      'workspace_vm_changed'
    )
    expect(events).toEqual([])
  })

  it('keeps the hold when the VM was replaced between sleep and recovery', async () => {
    const { sleeps, envTarget, events, platform, lifecycle } = await envSleepCoordinator({
      terminalError: new Error('disconnect')
    })
    await sleeps.sleep({ targets: [envTarget] })
    const original = platform.readVm
    platform.readVm = () => ({
      id: 'replacement',
      runtimeEnvironmentId: 'env-1',
      status: 'running'
    })
    const waking = deferred()
    platform.resumeVm = async () => {
      await waking.promise
      return null
    }
    const opening = sleeps.holdOpen(ENV, true, 5000)
    const [retry] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    waking.resolve()
    expect(await opening).toBe('up')
    expect(retry?.failure).toBe('workspace_vm_changed')
    expect(events).not.toContain(`suspend:${ENV}`)
    expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('runtime:env-1', ENV)])
    platform.readVm = original
    await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(lifecycle.pausedKeys()).toEqual([])
  })

  it('installs a queue pause when a first hostGone sleep loses terminal contact and suspension fails', async () => {
    const key = workspaceLifecycleKey('runtime:env-1', ENV)
    const { sleeps, lifecycle, envTarget, events } = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      suspendError: new Error('busy')
    })
    const [failed] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(failed?.vmSuspendFailure).toBe('busy')
    expect(lifecycle.pausedKeys()).toEqual([key])
    await sleeps.wake(ENV)
    const observeIndex = events.indexOf('rpc:terminal.list')
    const wakeIndex = events.indexOf(`wake:${ENV}`)
    expect(observeIndex).toBeGreaterThanOrEqual(0)
    expect(wakeIndex).toBeGreaterThan(observeIndex)
    expect(lifecycle.pausedKeys()).toEqual([])

    const skipped = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      skipSuspend: true
    })
    const [unconfirmed] = await skipped.sleeps.sleep({
      targets: [skipped.envTarget],
      hostGone: true
    })
    expect(unconfirmed?.vmSuspendFailure).toBe('workspace_vm_suspend_unconfirmed')
    expect(skipped.lifecycle.pausedKeys()).toEqual([key])

    const chatSilent = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      chatError: new Error('disconnect'),
      suspendError: new Error('busy')
    })
    const [chatFailed] = await chatSilent.sleeps.sleep({
      targets: [chatSilent.envTarget],
      hostGone: true
    })
    expect(chatFailed?.vmSuspendFailure).toBe('busy')
    expect(chatSilent.lifecycle.pausedKeys()).toEqual([key])

    const reopened = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      skipSuspend: true
    })
    const pendingReopen = reopened.sleeps.sleep({
      targets: [reopened.envTarget],
      hostGone: true
    })
    reopened.sleeps.noteReopened(ENV)
    expect((await pendingReopen)[0]?.failure).toBe('workspace_reopened')
    expect(reopened.lifecycle.pausedKeys()).toEqual([key])
  })

  it('does not clear a previous sleep hold after a failed suspend', async () => {
    const { sleeps, lifecycle, envTarget } = await envSleepCoordinator({
      terminalError: new Error('disconnect'),
      suspendError: new Error('busy')
    })
    await sleeps.sleep({ targets: [envTarget] })
    const [result] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(result?.vmSuspendFailure).toBe('busy')
    expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('runtime:env-1', ENV)])
  })

  it('refuses an ambiguous host-gone waiver before stopping multiple workspaces', async () => {
    const { sleeps, events } = await envSleepCoordinator({ terminalError: new Error('disconnect') })
    await expect(
      sleeps.sleep({ targets: [target(A), target(ENV)], hostGone: true })
    ).rejects.toThrow('host_gone_requires_one_workspace')
    expect(events).toEqual([])
  })

  it('still refuses VM suspension under hostGone when the host answers with live terminals', async () => {
    const { sleeps, events, notices } = await envSleepCoordinator({
      terminalError: Object.assign(new Error('terminal_worktree_sleep_still_live'), {
        code: 'terminal_worktree_sleep_still_live'
      })
    })

    const [outcome] = await sleeps.sleep({ targets: [target(ENV)], hostGone: true })
    expect(outcome?.failure).toBe('terminal_worktree_sleep_still_live')
    expect(events).toEqual(['rpc:terminal.sleep'])
    expect(notices.filter((n) => n.phase === 'ended')).toEqual([{ phase: 'ended', slept: false }])
  })

  it('suspends self-hosted VM on terminal_liveness_unavailable when hostGone is true, but not on answered refusal', async () => {
    const { sleeps, events } = await envSleepCoordinator({
      terminalError: null,
      localTerminalError: new Error('terminal_liveness_unavailable')
    })

    const [outcome] = await sleeps.sleep({ targets: [target(A)], hostGone: true })
    expect(outcome).toEqual({ worktreeId: A, chatFailed: false, receipts: [] })
    expect(events).toContain(`suspend:${A}`)

    const refused = await envSleepCoordinator({
      terminalError: null,
      localTerminalError: new Error('terminal_stop_refused')
    })
    const [refusedOutcome] = await refused.sleeps.sleep({ targets: [target(A)], hostGone: true })
    expect(refusedOutcome?.failure).toBe('terminal_stop_refused')
    expect(refused.events).not.toContain(`suspend:${A}`)
  })

  it('does not suspend a running VM when local admission rejects both stops', async () => {
    const terminalError = new RuntimeRpcCallQueueOverloadError('selector')
    const { sleeps, envTarget, events, notices } = await envSleepCoordinator({
      terminalError,
      chatError: new RemoteRuntimeClientError(
        'remote_runtime_busy',
        'Remote runtime request limit reached'
      )
    })
    const [result] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(result?.failure).toBe(terminalError.message)
    expect(result?.chatFailed).toBe(true)
    expect(events).not.toContain(`suspend:${ENV}`)
    expect(notices.at(-1)).toEqual({ phase: 'ended', slept: false })
  })

  it('treats coded RemoteRuntimeClientError transport failures as lost contact for terminal.sleep, legacy polling, and chats', async () => {
    const { sleeps, lifecycle, envTarget, events, notices } = await envSleepCoordinator({
      terminalError: new RemoteRuntimeClientError('runtime_timeout', 'timed out'),
      chatError: new RemoteRuntimeClientError('remote_runtime_unavailable', 'offline')
    })
    const [directOutcome] = await sleeps.sleep({ targets: [envTarget], hostGone: true })
    expect(directOutcome).toEqual({
      worktreeId: ENV,
      chatFailed: false,
      receipts: []
    })
    expect(events).toEqual([
      'rpc:terminal.sleep',
      'rpc:agentSession.sleepWorkspace',
      `suspend:${ENV}`
    ])
    expect(notices.at(-1)).toEqual({ phase: 'ended', slept: true })
    expect(lifecycle.pausedKeys()).toEqual([])

    const firstList = deferred()
    const legacyTimeout = await envSleepCoordinator({
      terminalError: null,
      legacy: 'timeout',
      listed: firstList.resolve
    })
    await import('./workspace-sleep-execution')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const pending = legacyTimeout.sleeps.sleep({ targets: [target(ENV)], hostGone: true })
      await firstList.promise
      await vi.advanceTimersByTimeAsync(16000)
      const [legacyOutcome] = await pending
      expect(legacyOutcome).toEqual({ worktreeId: ENV, chatFailed: false, receipts: [] })
      expect(legacyTimeout.events).toContain(`suspend:${ENV}`)
      expect(legacyTimeout.notices.at(-1)).toEqual({ phase: 'ended', slept: true })
    } finally {
      vi.useRealTimers()
    }
  })
})
