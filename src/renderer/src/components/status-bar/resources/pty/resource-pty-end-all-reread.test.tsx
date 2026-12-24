// @vitest-environment happy-dom

import { useEffect, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type {
  PtyListedSession,
  PtySessionLifecycle
} from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import type { TerminalProcessInspection } from '../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { useResourceSessionInventory } from '../inventory/use-resource-session-inventory'
import { ResourcePtyPanel, type ResourcePtyEndAllConfirmation } from './ResourcePtyPanel'
import { useResourcePtyActions } from './use-resource-pty-actions'

const STALE_INVENTORY_ERROR = new Error(
  "Error invoking remote method 'pty:listSessions': Error: Terminal session owner could not be verified: stale inventory"
)

const EMPTY_STAMPS = {
  table: { byKey: new Map<string, number>(), keysById: new Map<string, Set<string>>() }
}

const WT1 = makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo/wt-1', displayName: 'Alpha' })
const WT2 = makeWorktree({ id: 'wt-2', repoId: 'repo-1', path: '/repo/wt-2', displayName: 'Beta' })
const WORKTREES = [WT1, WT2]
const NOOP = (): void => {}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSession(
  id: string,
  worktreeId = 'wt-1',
  incarnationId = `inc-${id}`
): PtyListedSession {
  return {
    id,
    incarnationId,
    cwd: `/repo/${worktreeId}`,
    title: 'zsh',
    foregroundProcess: 'zsh',
    rootProcessId: 1000,
    worktreeId,
    fencedTermination: true,
    idleFencedTermination: true,
    agentOwnership: 'absent'
  }
}

function makeTab(id: string, ptyId: string, worktreeId: string) {
  return {
    id,
    ptyId,
    worktreeId,
    title: ptyId,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function makeBindings(
  wt1Ids: readonly string[],
  wt2Ids: readonly string[] = []
): ComponentProps<typeof ResourcePtyPanel>['bindings'] {
  const all = [...wt1Ids, ...wt2Ids]
  return {
    tabsByWorktree: {
      'wt-1': wt1Ids.map((id) => makeTab(`tab-${id}`, id, 'wt-1')),
      'wt-2': wt2Ids.map((id) => makeTab(`tab-${id}`, id, 'wt-2'))
    },
    ptyIdsByTabId: Object.fromEntries(all.map((id) => [`tab-${id}`, [id]])),
    terminalLayoutsByTabId: {},
    workspaceSessionReady: true
  }
}

function Harness({
  active = true,
  bindings,
  onConfirmEndAll = NOOP,
  onInventory
}: {
  active?: boolean
  bindings: ComponentProps<typeof ResourcePtyPanel>['bindings']
  onConfirmEndAll?: (confirmation: ResourcePtyEndAllConfirmation) => void
  onInventory?: (inventory: ReturnType<typeof useResourceSessionInventory>) => void
}) {
  const inventory = useResourceSessionInventory(true, active, true)
  const actions = useResourcePtyActions(inventory)
  useEffect(() => {
    onInventory?.(inventory)
  }, [inventory, onInventory])
  return (
    <TooltipProvider>
      <ResourcePtyPanel
        active={active}
        inventory={inventory}
        actions={actions}
        bindings={bindings}
        worktrees={WORKTREES}
        repos={[]}
        projectGroups={[]}
        runtimePaneTitlesByTabId={{}}
        liveTabs={bindings.tabsByWorktree}
        activityStamps={{
          worktreeActivityStamps: EMPTY_STAMPS,
          folderActivityStamps: EMPTY_STAMPS
        }}
        onNavigate={NOOP}
        onConfirmEndAll={onConfirmEndAll}
      />
    </TooltipProvider>
  )
}

async function setupWaitingOnReread(options: {
  ptyIds: readonly string[]
  inspection: TerminalProcessInspection
}) {
  vi.useFakeTimers()
  const spawnListeners = new Set<(event: PtySessionLifecycle) => void>()
  const tracked: { name: string; props: Record<string, unknown> }[] = []
  const reread = createDeferred<PtyListedSession[]>()
  const initialSessions = options.ptyIds.map((id) => makeSession(id, 'wt-1'))
  let listCalls = 0
  const listSessions = vi.fn(() => {
    listCalls += 1
    if (listCalls === 1) {
      return Promise.resolve(initialSessions)
    }
    if (listCalls === 2) {
      return Promise.reject(STALE_INVENTORY_ERROR)
    }
    return reread.promise
  })
  const inspects = options.ptyIds.map(() => createDeferred<TerminalProcessInspection>())
  let inspectIndex = 0
  const inspectProcess = vi.fn(() => inspects[inspectIndex++]!.promise)
  const killFenced = vi.fn().mockResolvedValue({ outcome: 'ended' })

  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: {
      pty: {
        listSessions,
        inspectProcess,
        cancelRunningWorkCheck: vi.fn(),
        killFenced,
        onSpawned: (cb: (event: PtySessionLifecycle) => void) => {
          spawnListeners.add(cb)
          return () => spawnListeners.delete(cb)
        },
        onExit: () => () => {}
      },
      telemetryTrack: vi.fn(async (name: string, props: Record<string, unknown>) => {
        tracked.push({ name, props })
        return true
      })
    }
  })

  const bindings = makeBindings(options.ptyIds)
  const onConfirmEndAll = vi.fn<(confirmation: ResourcePtyEndAllConfirmation) => void>()
  let latestInventory!: ReturnType<typeof useResourceSessionInventory>
  const handleInventory = (inv: ReturnType<typeof useResourceSessionInventory>) => {
    latestInventory = inv
  }
  const renderHarness = (nextBindings = bindings, active = true) => (
    <Harness
      active={active}
      bindings={nextBindings}
      onConfirmEndAll={onConfirmEndAll}
      onInventory={handleInventory}
    />
  )

  const view = render(renderHarness())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })

  fireEvent.click(screen.getByRole('button', { name: /End all PTYs in Alpha/i }))
  expect(screen.getByText('Checking processes…')).toBeTruthy()

  // Advance past the cache cooldown and trigger a stale listing so the real cache enters rereading.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100)
    for (const cb of spawnListeners) {
      cb({ id: 'pty-new', incarnationId: 'inc-pty-new', hostId: 'local' })
    }
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(latestInventory.rereading).toBe(true)

  await act(async () => {
    for (const deferred of inspects) {
      deferred.resolve(options.inspection)
    }
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(screen.getByText('Checking processes…')).toBeTruthy()
  expect(killFenced).not.toHaveBeenCalled()
  expect(onConfirmEndAll).not.toHaveBeenCalled()
  expect(tracked).toEqual([])

  return {
    view,
    reread,
    tracked,
    killFenced,
    onConfirmEndAll,
    getListCalls: () => listCalls,
    rerender: (nextBindings = bindings, active = true) =>
      view.rerender(renderHarness(nextBindings, active)),
    settleReread: async (action: () => void) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      await act(async () => {
        action()
        await vi.advanceTimersByTimeAsync(0)
      })
    }
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ResourcePtyPanel End all while terminal list is rereading', () => {
  it('waits on the idle path and ends only targets still in the group with the same incarnation', async () => {
    const ctx = await setupWaitingOnReread({
      ptyIds: ['pty-1', 'pty-2', 'pty-3'],
      inspection: { foregroundProcess: 'zsh', hasChildProcesses: false, runningWork: 'idle' }
    })

    ctx.rerender(makeBindings(['pty-1', 'pty-3'], ['pty-2']))
    await ctx.settleReread(() => {
      ctx.reread.resolve([
        makeSession('pty-1', 'wt-1', 'inc-pty-1'),
        makeSession('pty-2', 'wt-2', 'inc-pty-2'),
        makeSession('pty-3', 'wt-1', 'inc-pty-3-replaced')
      ])
    })

    expect(ctx.killFenced).toHaveBeenCalledTimes(1)
    expect(ctx.killFenced).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'pty-1',
        expectedIncarnationId: 'inc-pty-1',
        requireIdle: true
      })
    )
    expect(screen.queryByText('Checking processes…')).toBeNull()
    expect(ctx.tracked.map((event) => event.props)).toEqual([
      { result: 'all_ended', asked_first: false }
    ])
  })

  it('waits on the running-work path and asks for confirmation once the reread settles', async () => {
    const ctx = await setupWaitingOnReread({
      ptyIds: ['pty-1'],
      inspection: { foregroundProcess: 'vim', hasChildProcesses: true, runningWork: 'running' }
    })

    await ctx.settleReread(() => {
      ctx.reread.resolve([makeSession('pty-1', 'wt-1')])
    })

    expect(ctx.onConfirmEndAll).toHaveBeenCalledTimes(1)
    expect(ctx.onConfirmEndAll.mock.calls[0]?.[0].runningCount).toBe(1)
    expect(screen.queryByText('Checking processes…')).toBeNull()
    expect(ctx.killFenced).not.toHaveBeenCalled()

    await act(async () => {
      ctx.onConfirmEndAll.mock.calls[0]?.[0].confirm()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(ctx.killFenced).toHaveBeenCalledTimes(1)
    expect(ctx.tracked.map((event) => event.props)).toEqual([
      { result: 'all_ended', asked_first: true }
    ])
  })

  it('ends nothing and shows Couldn’t refresh when the reread fails', async () => {
    const ctx = await setupWaitingOnReread({
      ptyIds: ['pty-1'],
      inspection: { foregroundProcess: 'zsh', hasChildProcesses: false, runningWork: 'idle' }
    })

    await ctx.settleReread(() => {
      ctx.reread.reject(new Error('Daemon connection closed'))
    })

    expect(screen.queryByText('Checking processes…')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain("Couldn't refresh")
    expect(ctx.killFenced).not.toHaveBeenCalled()
    expect(ctx.onConfirmEndAll).not.toHaveBeenCalled()
    expect(ctx.tracked.map((event) => event.props)).toEqual([
      { result: 'not_started', reason: 'list_unreadable', asked_first: false }
    ])
  })

  it('drops the waiting press when the panel closes and reopens before the reread settles', async () => {
    const ctx = await setupWaitingOnReread({
      ptyIds: ['pty-1'],
      inspection: { foregroundProcess: 'zsh', hasChildProcesses: false, runningWork: 'idle' }
    })

    ctx.rerender(undefined, false)
    ctx.rerender(undefined, true)

    await ctx.settleReread(() => {
      ctx.reread.resolve([makeSession('pty-1', 'wt-1')])
    })

    expect(ctx.getListCalls()).toBe(3)
    expect(screen.queryByText('Checking processes…')).toBeNull()
    expect(ctx.killFenced).not.toHaveBeenCalled()
    expect(ctx.onConfirmEndAll).not.toHaveBeenCalled()
    expect(ctx.tracked).toEqual([])
  })
})
