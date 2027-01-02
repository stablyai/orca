// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { ManagedRuntimeOperation } from '#shared/agent-launch/installation/managed-runtime-install'
import type { TerminalSideEffectBatch } from '#shared/terminal/output/terminal-side-effect-facts'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { dispatchTerminalCommandFinishedEvent } from '@/lib/terminal/output/terminal-command-finished-event'
import { useAppStore } from '@/store'
import type * as InstallerRunModule from './installer-run'
import { signInGettingProgram, type MissingProgramRun } from './missing-program-sign-in'

const host = vi.hoisted(() => ({
  published: new Map<'operation', ManagedRuntimeOperation>(),
  listeners: new Set<() => void>(),
  answers: new Set<() => void>(),
  holdAnswer: vi.fn(() => false),
  install: vi.fn<() => Promise<void>>(),
  cancel: vi.fn<(subject: unknown, id: string) => Promise<void>>(async () => {})
}))
vi.mock('@/runtime/hosts/installation/managed-runtime-install-status', () => ({
  installManagedRuntime: host.install,
  cancelManagedRuntimeInstall: host.cancel,
  observeManagedRuntimeInstall: (_subject: unknown, onAnswered?: () => void) => {
    if (onAnswered && host.holdAnswer()) {
      host.answers.add(onAnswered)
    } else {
      onAnswered?.()
    }
    return () => {}
  },
  readManagedRuntimeInstall: () => ({
    kind: 'known',
    state: { operation: host.published.get('operation') ?? null }
  }),
  subscribeManagedRuntimeInstalls: (listener: () => void) => {
    host.listeners.add(listener)
    return () => host.listeners.delete(listener)
  }
}))

const inspectProcess = vi.hoisted(() => vi.fn<() => Promise<TerminalProcessInspection | null>>())
vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: inspectProcess
}))

const installer = vi.hoisted(() => ({
  useReal: false,
  start: vi.fn(),
  close: vi.fn(),
  ended: new Set<() => void>()
}))
vi.mock('./installer-run', async (importOriginal) => {
  const actual = await importOriginal<typeof InstallerRunModule>()
  return {
    startInstaller: (agent: 'claude' | 'codex') => {
      if (installer.useReal) {
        return actual.startInstaller(agent)
      }
      installer.start(agent)
      return {
        tabId: 'tab',
        worktreeId: 'setup',
        close: installer.close,
        onEnded: (ended: () => void) => {
          installer.ended.add(ended)
          return () => installer.ended.delete(ended)
        }
      }
    }
  }
})

const counted = vi.hoisted(() => vi.fn())
vi.mock('@/diagnostics/telemetry/telemetry', () => ({ track: counted }))

const missing = new Error('missing')
const publish = (
  id: string,
  phase: ManagedRuntimeOperation['phase'],
  failure?: ManagedRuntimeOperation['failure']
) => {
  host.published.set('operation', {
    id,
    kind: 'install',
    phase,
    downloadedBytes: 0,
    totalBytes: null,
    failure
  })
  host.listeners.forEach((listener) => listener())
}

function start(opensAsChat: boolean, answers: ('missing' | 'ok')[]) {
  const controller = new AbortController()
  const signIn = vi.fn(async (found: () => void) => {
    if (answers.shift() === 'missing') {
      throw missing
    }
    found()
    return 'account'
  })
  const shown: (MissingProgramRun | null)[] = []
  const result = signInGettingProgram({
    agent: 'claude',
    opensAsChat,
    way: 'copy_link',
    isMissing: (error) => error === missing,
    signIn,
    show: (run) => shown.push(run),
    signal: controller.signal
  })
  result.catch(() => {})
  return { controller, signIn, shown, result, last: () => shown.at(-1) }
}

beforeEach(() => {
  host.published.clear()
  host.answers.clear()
  host.holdAnswer.mockReturnValue(false)
  host.install.mockReset().mockImplementation(async () => {
    publish('run', 'downloading')
  })
  host.cancel.mockClear()
  counted.mockClear()
  installer.useReal = false
  installer.start.mockClear()
  installer.close.mockClear()
  installer.ended.clear()
  inspectProcess.mockReset()
})

// Installs software on the person's computer: one press, one run, and its end closes the terminal.
it('runs the installer once per press and lets go of it when the sign-in goes on', async () => {
  const flow = start(false, ['missing', 'missing', 'ok'])
  await vi.waitFor(() => expect(flow.last()?.step).toMatchObject({ phase: 'offered' }))
  expect(installer.start).not.toHaveBeenCalled()
  flow.last()?.proceed()
  await vi.waitFor(() => expect(installer.ended.size).toBe(1))
  flow.last()?.proceed()
  expect(installer.start).toHaveBeenCalledTimes(1)
  installer.ended.forEach((ended) => ended())
  await vi.waitFor(() => expect(flow.last()?.step).toMatchObject({ phase: 'failed' }))
  expect(installer.close).not.toHaveBeenCalled()
  flow.last()?.proceed()
  await vi.waitFor(() => expect(installer.start).toHaveBeenCalledTimes(2))
  expect(installer.close).toHaveBeenCalledTimes(1)
  installer.ended.forEach((ended) => ended())
  await expect(flow.result).resolves.toBe('account')
  // Found ends the step, so a page that shows the box again has no run left to show.
  expect(flow.last()).toBeNull()
  expect(installer.start).toHaveBeenCalledTimes(2)
  expect(installer.close).toHaveBeenCalledTimes(2)
  expect(host.install).not.toHaveBeenCalled()
})

it('stops the installer on cancel', async () => {
  const flow = start(false, ['missing', 'ok'])
  await vi.waitFor(() => expect(flow.last()?.step).toMatchObject({ phase: 'offered' }))
  flow.last()?.proceed()
  await vi.waitFor(() => expect(installer.ended.size).toBe(1))
  flow.controller.abort(new Error('cancelled'))
  await expect(flow.result).rejects.toThrow('cancelled')
  expect(installer.close).toHaveBeenCalledTimes(1)
  expect(flow.signIn).toHaveBeenCalledTimes(1)
})

it('downloads for a chat agent, offers another try after a failure, then signs in once', async () => {
  const flow = start(true, ['missing', 'ok'])
  await vi.waitFor(() => expect(host.install).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(host.listeners.size).toBe(1))
  publish('run', 'failed', { code: 'network' })
  await vi.waitFor(() =>
    expect(flow.last()?.step).toMatchObject({ failure: { cause: { code: 'network' } } })
  )
  expect(flow.signIn).toHaveBeenCalledTimes(1)
  flow.last()?.proceed()
  await vi.waitFor(() => expect(host.install).toHaveBeenCalledTimes(2))
  await vi.waitFor(() => expect(host.listeners.size).toBe(1))
  publish('run', 'succeeded')
  await expect(flow.result).resolves.toBe('account')
  expect(flow.signIn).toHaveBeenCalledTimes(2)
  // Main counts the sign-in that got an account, so the missed look must not count as well.
  expect(counted.mock.calls.map(([name, props]) => [name, props.result])).toEqual([
    ['account_program_result', 'failed'],
    ['account_program_result', 'ok']
  ])
})

it.each([
  ['its own', null, 1],
  ['nobody else’s', 'run', 0]
])('stops %s download on cancel and never signs in afterwards', async (_, running, cancels) => {
  // The answer kept from an earlier look says nothing of a download started since.
  publish('earlier', 'cancelled')
  host.holdAnswer.mockReturnValue(true)
  const flow = start(true, ['missing', 'ok'])
  await vi.waitFor(() => expect(host.answers.size).toBe(1))
  expect(host.install).not.toHaveBeenCalled()
  if (running) {
    publish(running, 'downloading')
  }
  host.answers.forEach((answered) => answered())
  await vi.waitFor(() => expect(host.install).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(host.listeners.size).toBe(1))
  flow.controller.abort(new Error('cancelled'))
  await expect(flow.result).rejects.toThrow('cancelled')
  publish('run', 'succeeded')
  expect(host.cancel).toHaveBeenCalledTimes(cancels)
  expect(flow.signIn).toHaveBeenCalledTimes(1)
})

function bindInstallerPty(run: MissingProgramRun | null | undefined, ptyId: string): string {
  const step = run?.step
  if (step?.kind !== 'install' || !step.installer) {
    throw new Error('installer not started')
  }
  const { tabId, worktreeId } = step.installer
  useAppStore.setState((state) => {
    const existing = state.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)
    return {
      tabsByWorktree: {
        ...state.tabsByWorktree,
        [worktreeId]: [
          existing
            ? { ...existing, ptyId }
            : {
                id: tabId,
                ptyId,
                worktreeId,
                title: 'CLI',
                customTitle: null,
                color: null,
                sortOrder: 0,
                createdAt: 1
              }
        ]
      },
      pendingStartupByTabId: Object.fromEntries(
        Object.entries(state.pendingStartupByTabId).filter(([id]) => id !== tabId)
      )
    }
  })
  return worktreeId
}

// Slow PowerShell startup has no child on early looks; treating that as ended fails mid-install.
it('waits past no-child startup looks until the installer runs and finishes, never showing failed', async () => {
  vi.useFakeTimers()
  try {
    installer.useReal = true
    let installed = false
    const inspections: TerminalProcessInspection[] = [
      {
        foregroundProcess: 'powershell.exe',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      },
      {
        foregroundProcess: 'powershell.exe',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      },
      {
        foregroundProcess: 'powershell.exe',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      },
      {
        foregroundProcess: 'powershell.exe',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      }
    ]
    let look = 0
    inspectProcess.mockImplementation(async () => {
      const next = inspections[Math.min(look, inspections.length - 1)]
      look += 1
      if (look === 4) {
        installed = true
      }
      return next
    })
    const controller = new AbortController()
    const shown: (MissingProgramRun | null)[] = []
    const signIn = vi.fn(async (found: () => void) => {
      if (!installed) {
        throw missing
      }
      found()
      return 'account'
    })
    const result = signInGettingProgram({
      agent: 'codex',
      opensAsChat: false,
      way: 'copy_link',
      isMissing: (error) => error === missing,
      signIn,
      show: (run) => shown.push(run),
      signal: controller.signal
    })
    await vi.advanceTimersByTimeAsync(0)
    shown.at(-1)?.proceed()
    await vi.advanceTimersByTimeAsync(10)
    bindInstallerPty(shown.at(-1), 'pty-slow-ps')

    await vi.advanceTimersByTimeAsync(3_100)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(inspectProcess).toHaveBeenCalledTimes(2)
    expect(
      shown.some((entry) => entry?.step.kind === 'install' && entry.step.phase === 'failed')
    ).toBe(false)
    expect(signIn).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(3_000)
    expect(inspectProcess).toHaveBeenCalledTimes(3)
    expect(signIn).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(3_000)
    await expect(result).resolves.toBe('account')
    expect(inspectProcess).toHaveBeenCalledTimes(4)
    expect(
      shown.some((entry) => entry?.step.kind === 'install' && entry.step.phase === 'failed')
    ).toBe(false)
    expect(signIn).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

// A quick installer that finishes between process looks still settles via OSC 133;D (visible or hidden).
it.each(['visible', 'hidden'] as const)(
  'settles a quick installer between looks when the shell reports command finished (%s)',
  async (mode) => {
    vi.useFakeTimers()
    const sideEffects: { emit?: (batch: TerminalSideEffectBatch) => void } = {}
    const previousApi = Reflect.get(window, 'api')
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        pty: {
          onSideEffect: (cb: (batch: TerminalSideEffectBatch) => void) => {
            sideEffects.emit = cb
            return () => {
              delete sideEffects.emit
            }
          }
        }
      }
    })
    try {
      installer.useReal = true
      let installed = false
      const controller = new AbortController()
      const shown: (MissingProgramRun | null)[] = []
      const signIn = vi.fn(async (found: () => void) => {
        if (!installed) {
          throw missing
        }
        found()
        return 'account'
      })
      const result = signInGettingProgram({
        agent: 'claude',
        opensAsChat: false,
        way: 'copy_link',
        isMissing: (error) => error === missing,
        signIn,
        show: (run) => shown.push(run),
        signal: controller.signal
      })
      await vi.advanceTimersByTimeAsync(0)
      shown.at(-1)?.proceed()
      await vi.advanceTimersByTimeAsync(10)
      const worktreeId = bindInstallerPty(shown.at(-1), 'pty-quick')

      await vi.advanceTimersByTimeAsync(200)
      installed = true
      if (mode === 'visible') {
        dispatchTerminalCommandFinishedEvent(worktreeId, 0, 'pane-quick')
      } else {
        sideEffects.emit?.({
          ptyId: 'pty-quick',
          seq: 1,
          facts: [{ kind: 'command-finished', exitCode: 0 }]
        })
      }
      await vi.advanceTimersByTimeAsync(0)
      await expect(result).resolves.toBe('account')
      expect(inspectProcess).not.toHaveBeenCalled()
      expect(
        shown.some((entry) => entry?.step.kind === 'install' && entry.step.phase === 'failed')
      ).toBe(false)
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
      vi.useRealTimers()
    }
  }
)
