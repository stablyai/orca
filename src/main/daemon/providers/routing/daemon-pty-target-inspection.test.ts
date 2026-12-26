import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyTargetInspection } from './daemon-pty-target-inspection'
import { DegradedDaemonOwnerRecovery } from './degraded-daemon-owner-recovery'
import type { TerminalProcessInspection } from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'

const adapters: DaemonPtyAdapter[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const adapter of adapters.splice(0)) {
    adapter.dispose()
  }
})

const prompt: TerminalProcessInspection = {
  foregroundProcess: 'bash',
  hasChildProcesses: false,
  childProcessEvidence: 'no-children',
  shellLifecycle: {
    phase: 'prompt',
    confidence: 'cooperative',
    source: 'managed-bash',
    reason: 'managed-bash-prompt',
    generation: 1,
    signalAgeMs: 0,
    ptyIncarnationId: 'inc-1',
    authorityGeneration: 'host-a'
  }
}

function adapter(name: string) {
  const owner = new DaemonPtyAdapter({
    socketPath: `/unused-${name}`,
    tokenPath: `/unused-${name}`
  })
  adapters.push(owner)
  vi.spyOn(owner, 'hasPty').mockReturnValue(true)
  vi.spyOn(owner, 'inspectProcess').mockResolvedValue(prompt)
  return owner
}

describe.each(['daemon', 'degraded'] as const)('%s lifecycle evidence owner fences', (mode) => {
  function inspection(owners: DaemonPtyAdapter[], routes: Map<string, DaemonPtyAdapter>) {
    if (mode === 'daemon') {
      return new DaemonPtyTargetInspection(
        () => owners,
        routes,
        () => 'inc-1',
        (id) => routes.get(id)
      )
    }
    const recovery = new DegradedDaemonOwnerRecovery(owners, owners, routes, async () => {
      throw new Error('inspection must not spawn')
    })
    for (const [id, owner] of routes) {
      recovery.recordRoute(id, owner, 'inc-1')
    }
    return { inspectProcess: recovery.inspectShellLifecycle.bind(recovery) }
  }
  it('keeps a uniquely established owner observable', async () => {
    const owner = adapter('a')
    const target = inspection([owner], new Map([['pty', owner]]))
    await expect(
      target.inspectProcess('pty', { includeShellLifecycle: true })
    ).resolves.toMatchObject({
      shellLifecycle: { phase: 'prompt', authorityGeneration: 'host-a' }
    })
  })

  it('refuses ambiguous owners instead of borrowing the first prompt', async () => {
    const owners = [adapter('a'), adapter('b')]
    const target = inspection(owners, new Map())
    await expect(target.inspectProcess('pty', { includeShellLifecycle: true })).rejects.toThrow(
      'terminal_gone'
    )
  })

  it('cannot publish a prompt after the owning route changes during inspection', async () => {
    const first = adapter('a'),
      second = adapter('b')
    let release = (_value: TerminalProcessInspection): void => {
      throw new Error('not initialized')
    }
    const pending = new Promise<TerminalProcessInspection>((resolve) => {
      release = resolve
    })
    vi.spyOn(first, 'inspectProcess').mockReturnValue(pending)
    const routes = new Map([['pty', first]])
    const target = inspection([first, second], routes)
    const reading = target.inspectProcess('pty', { includeShellLifecycle: true })
    routes.set('pty', second)
    release(prompt)
    await expect(reading).rejects.toThrow('terminal_handle_stale')
  })
})

describe('unverified daemon input routes', () => {
  it('does not upgrade a first-owner ordinary read into lifecycle ownership proof', async () => {
    const owners = [adapter('a'), adapter('b')]
    const routes = new Map<string, DaemonPtyAdapter>()
    const target = new DaemonPtyTargetInspection(
      () => owners,
      routes,
      () => undefined,
      () => undefined
    )
    await target.inspectProcess('pty', undefined)
    await expect(target.inspectProcess('pty', { includeShellLifecycle: true })).rejects.toThrow(
      'terminal_gone'
    )
  })

  it('requires verified ownership even when only one adapter currently claims the ID', async () => {
    const owners = [adapter('a')]
    const target = new DaemonPtyTargetInspection(
      () => owners,
      new Map(),
      () => undefined,
      () => undefined
    )
    await expect(target.inspectProcess('pty', { includeShellLifecycle: true })).rejects.toThrow(
      'terminal_gone'
    )
  })
})
