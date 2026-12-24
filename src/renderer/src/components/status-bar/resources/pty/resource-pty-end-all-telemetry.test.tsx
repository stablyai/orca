// @vitest-environment happy-dom

import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtyFencedTerminationOutcome } from '../../../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { terminalEndAllFinishedSchema } from '../../../../../../shared/telemetry/schemas/telemetry-end-all-sent-request-event-schemas'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { useResourceSessionInventory } from '../inventory/use-resource-session-inventory'
import { ResourcePtyPanel, type ResourcePtyEndAllConfirmation } from './ResourcePtyPanel'
import type { ResourcePtyRow } from './resource-pty-view-model'
import { useResourcePtyActions } from './use-resource-pty-actions'

const EMPTY_TAB_BINDINGS = {
  tabsByWorktree: {},
  ptyIdsByTabId: {},
  terminalLayoutsByTabId: {},
  workspaceSessionReady: true
}

const EMPTY_STAMPS = {
  table: { byKey: new Map<string, number>(), keysById: new Map<string, Set<string>>() }
}
const EMPTY_WORKTREES: never[] = []

function makeSession(id: string): PtyListedSession {
  return {
    id,
    incarnationId: `inc-${id}`,
    cwd: '/repo/ws',
    title: id,
    fencedTermination: true,
    idleFencedTermination: true,
    agentOwnership: 'absent'
  }
}

function makeRow(id: string, group = 'wt-1'): ResourcePtyRow {
  const session = makeSession(id)
  return {
    identity: `${id}:${session.incarnationId}`,
    session,
    label: id,
    usesRuntimeTitle: false,
    sortName: id,
    lastActivityAt: 1,
    workspace: group,
    project: 'repo',
    workspaceId: group,
    workspacePath: '/repo/ws',
    tabId: `tab-${id}`,
    paneKey: null,
    binding: 'bound'
  }
}

function makeInventory(
  sessions: readonly PtyListedSession[],
  overrides: Partial<{ sessionsError: boolean; rereading: boolean }> = {}
): ReturnType<typeof useResourceSessionInventory> {
  return {
    sessionInventory: { sessions: [...sessions], count: sessions.length },
    observedAt: 1_000,
    loading: false,
    sessionsError: overrides.sessionsError ?? false,
    rereading: overrides.rereading ?? false,
    refreshSessions: vi.fn(async () => {}),
    clearSessionsError: vi.fn(),
    removeSession: vi.fn(),
    removeSessions: vi.fn(),
    invalidate: vi.fn(),
    hasSession: vi.fn(() => true),
    subscribeRemoval: vi.fn(() => () => {})
  }
}

function setupWindowApi(opts: {
  killFenced: (req: { id: string }) => Promise<PtyFencedTerminationOutcome>
  inspectProcess?: () => Promise<{ runningWork: 'idle' | 'running' | 'unverifiable' }>
}) {
  const tracked: { name: string; props: Record<string, unknown> }[] = []
  const killFenced = vi.fn(opts.killFenced)
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: {
      pty: {
        killFenced,
        inspectProcess: vi.fn(opts.inspectProcess ?? (async () => ({ runningWork: 'idle' }))),
        cancelRunningWorkCheck: vi.fn()
      },
      telemetryTrack: vi.fn(async (name: string, props: Record<string, unknown>) => {
        tracked.push({ name, props })
        return true
      })
    }
  })
  return { tracked, killFenced }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('terminal_end_all_finished telemetry', () => {
  it('records each result, enforces reason precedence, maps legacy unverifiable, and omits non-End-all actions', async () => {
    const outcomes = new Map<string, PtyFencedTerminationOutcome | 'throw'>()
    const { tracked } = setupWindowApi({
      killFenced: async ({ id }) => {
        const next = outcomes.get(id)
        if (next === 'throw') {
          throw new Error('ipc dropped')
        }
        return next ?? { outcome: 'ended' }
      }
    })
    const rows = [
      makeRow('p1'),
      makeRow('p2'),
      makeRow('p3'),
      makeRow('p4'),
      makeRow('p5'),
      makeRow('p6')
    ]
    const inventory = makeInventory(rows.map((r) => r.session))
    const { result } = renderHook(() => useResourcePtyActions(inventory))

    // all_ended: ended + already_exited + replaced -> no reason property.
    outcomes.set('p1', { outcome: 'ended' })
    outcomes.set('p2', { outcome: 'already_exited' })
    outcomes.set('p3', { outcome: 'refused', reason: 'replaced' })
    await act(async () => {
      await result.current.endMany(rows.slice(0, 3), { endAll: { askedFirst: false } })
    })

    // some_left order: agent_running > work_started > open_elsewhere.
    outcomes.set('p1', { outcome: 'refused', reason: 'attached' })
    outcomes.set('p2', { outcome: 'refused', reason: 'running_work' })
    await act(async () => {
      await result.current.endMany(rows.slice(0, 2), { endAll: { askedFirst: false } })
    })
    outcomes.set('p3', { outcome: 'refused', reason: 'claimed' })
    await act(async () => {
      await result.current.endMany(rows.slice(0, 3), { endAll: { askedFirst: true } })
    })

    // failed beats some_left; failed order: host_no_answer > still_running > check_failed > not_confirmed > not_supported.
    outcomes.set('p1', { outcome: 'refused', reason: 'claimed' })
    outcomes.set('p2', { outcome: 'refused', reason: 'unsupported' })
    await act(async () => {
      await result.current.endMany(rows.slice(0, 2), { endAll: { askedFirst: false } })
    })
    // Older daemon sends unverifiable with no cause -> not_confirmed, beating not_supported.
    outcomes.set('p3', { outcome: 'refused', reason: 'unverifiable' })
    await act(async () => {
      await result.current.endMany(rows.slice(0, 3), { endAll: { askedFirst: false } })
    })
    outcomes.set('p4', { outcome: 'refused', reason: 'unverifiable', cause: 'check_failed' })
    await act(async () => {
      await result.current.endMany(rows.slice(0, 4), { endAll: { askedFirst: false } })
    })
    outcomes.set('p5', { outcome: 'refused', reason: 'unverifiable', cause: 'still_running' })
    await act(async () => {
      await result.current.endMany(rows.slice(0, 5), { endAll: { askedFirst: false } })
    })
    outcomes.set('p6', 'throw')
    await act(async () => {
      await result.current.endMany(rows, { endAll: { askedFirst: true } })
    })

    // Single end and selection endMany send nothing.
    await act(async () => {
      result.current.end(rows[0]!)
      await result.current.endMany(rows.slice(0, 2))
    })

    expect(tracked.map((e) => e.props)).toEqual([
      { result: 'all_ended', asked_first: false },
      { result: 'some_left', reason: 'work_started', asked_first: false },
      { result: 'some_left', reason: 'agent_running', asked_first: true },
      { result: 'failed', reason: 'not_supported', asked_first: false },
      { result: 'failed', reason: 'not_confirmed', asked_first: false },
      { result: 'failed', reason: 'check_failed', asked_first: false },
      { result: 'failed', reason: 'still_running', asked_first: false },
      { result: 'failed', reason: 'host_no_answer', asked_first: true }
    ])
    for (const event of tracked) {
      expect(event.name).toBe('terminal_end_all_finished')
      expect(terminalEndAllFinishedSchema.safeParse(event.props).success).toBe(true)
    }
  })

  it('tracks overlapping End all presses separately and still fires when unmounted mid-batch', async () => {
    const resolvers = new Map<string, (v: PtyFencedTerminationOutcome) => void>()
    const { tracked } = setupWindowApi({
      killFenced: ({ id }) =>
        new Promise<PtyFencedTerminationOutcome>((resolve) => {
          resolvers.set(id, resolve)
        })
    })
    const rowsA = [makeRow('a1', 'wt-a'), makeRow('a2', 'wt-a')]
    const rowsB = [makeRow('b1', 'wt-b')]
    const inventory = makeInventory([...rowsA, ...rowsB].map((r) => r.session))
    const { result, unmount } = renderHook(() => useResourcePtyActions(inventory))

    let pressA!: Promise<void>
    let pressB!: Promise<void>
    act(() => {
      pressA = result.current.endMany(rowsA, { endAll: { askedFirst: false } })
      pressB = result.current.endMany(rowsB, { endAll: { askedFirst: true } })
    })

    // Close/unmount after terminals were told to end.
    unmount()
    resolvers.get('b1')!({ outcome: 'refused', reason: 'attached' })
    await pressB
    expect(tracked.map((e) => e.props)).toEqual([
      { result: 'some_left', reason: 'open_elsewhere', asked_first: true }
    ])

    resolvers.get('a1')!({ outcome: 'ended' })
    expect(tracked).toHaveLength(1)
    resolvers.get('a2')!({ outcome: 'already_exited' })
    await pressA
    expect(tracked.map((e) => e.props)).toEqual([
      { result: 'some_left', reason: 'open_elsewhere', asked_first: true },
      { result: 'all_ended', asked_first: false }
    ])
  })

  it('records dropped End all clicks when the list refreshes or fails during the check, skips empty groups, and sends nothing on cancel or close during check', async () => {
    const pendingInspects: ((v: { runningWork: 'idle' | 'running' | 'unverifiable' }) => void)[] =
      []
    const { tracked, killFenced: killFencedMock } = setupWindowApi({
      killFenced: async () => ({ outcome: 'ended' }),
      inspectProcess: () =>
        new Promise((resolve) => {
          pendingInspects.push(resolve)
        })
    })
    const finishInspect = async (runningWork: 'idle' | 'running' | 'unverifiable', count = 1) => {
      await waitFor(() => expect(pendingInspects.length).toBeGreaterThanOrEqual(count))
      const resolvers = pendingInspects.splice(0)
      await act(async () => {
        for (const resolve of resolvers) {
          resolve({ runningWork })
        }
      })
    }
    const wt1 = makeWorktree({ id: 'repo::/wt1', repoId: 'repo', lastActivityAt: 2 })
    const wt2 = makeWorktree({ id: 'repo::/wt2', repoId: 'repo', lastActivityAt: 1 })
    const makeTab = (id: string, ptyId: string, worktreeId: string) => ({
      id,
      ptyId,
      worktreeId,
      title: ptyId,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    })
    const session = makeSession('p1')
    const session2 = makeSession('p2')
    let inventory = makeInventory([session])
    let confirmation: ResourcePtyEndAllConfirmation | null = null

    function Harness({
      active,
      inv,
      bindings = EMPTY_TAB_BINDINGS,
      worktrees = EMPTY_WORKTREES
    }: {
      active: boolean
      inv: ReturnType<typeof useResourceSessionInventory>
      bindings?: ComponentProps<typeof ResourcePtyPanel>['bindings']
      worktrees?: ComponentProps<typeof ResourcePtyPanel>['worktrees']
    }) {
      const actions = useResourcePtyActions(inv)
      return (
        <TooltipProvider>
          <ResourcePtyPanel
            active={active}
            inventory={inv}
            actions={actions}
            bindings={bindings}
            worktrees={worktrees}
            repos={[]}
            projectGroups={[]}
            runtimePaneTitlesByTabId={{}}
            liveTabs={bindings.tabsByWorktree}
            activityStamps={{
              worktreeActivityStamps: EMPTY_STAMPS,
              folderActivityStamps: EMPTY_STAMPS
            }}
            onNavigate={vi.fn()}
            onConfirmEndAll={(c) => {
              confirmation = c
            }}
          />
        </TooltipProvider>
      )
    }

    const view = render(<Harness active inv={inventory} />)
    const getEndAllButton = () => view.getByRole('button', { name: /End all/i })

    // 1. Dropped click: both rereading and sessionsError flip true during check -> list_refreshing wins.
    fireEvent.click(getEndAllButton())
    inventory = makeInventory([session], { rereading: true, sessionsError: true })
    view.rerender(<Harness active inv={inventory} />)
    await finishInspect('idle')
    await waitFor(() => expect(tracked).toHaveLength(1))
    expect(tracked[0]?.props).toEqual({
      result: 'not_started',
      reason: 'list_refreshing',
      asked_first: false
    })

    // 2. Dropped click: only sessionsError flips true -> list_unreadable.
    inventory = makeInventory([session])
    view.rerender(<Harness active inv={inventory} />)
    fireEvent.click(getEndAllButton())
    inventory = makeInventory([session], { sessionsError: true })
    view.rerender(<Harness active inv={inventory} />)
    await finishInspect('idle')
    await waitFor(() => expect(tracked).toHaveLength(2))
    expect(tracked[1]?.props).toEqual({
      result: 'not_started',
      reason: 'list_unreadable',
      asked_first: false
    })

    // 3. Delayed check + last terminal moved to another workspace + unreadable list -> no event.
    const singleInWt1 = {
      tabsByWorktree: { [wt1.id]: [makeTab('tab-p1', 'p1', wt1.id)], [wt2.id]: [] },
      ptyIdsByTabId: { 'tab-p1': ['p1'] },
      terminalLayoutsByTabId: {},
      workspaceSessionReady: true
    }
    const movedToWt2 = {
      tabsByWorktree: { [wt1.id]: [], [wt2.id]: [makeTab('tab-p1', 'p1', wt2.id)] },
      ptyIdsByTabId: { 'tab-p1': ['p1'] },
      terminalLayoutsByTabId: {},
      workspaceSessionReady: true
    }
    inventory = makeInventory([session])
    view.rerender(<Harness active inv={inventory} bindings={singleInWt1} worktrees={[wt1, wt2]} />)
    fireEvent.click(getEndAllButton())
    inventory = makeInventory([session], { sessionsError: true })
    view.rerender(<Harness active inv={inventory} bindings={movedToWt2} worktrees={[wt1, wt2]} />)
    await finishInspect('idle')
    expect(tracked).toHaveLength(2)

    // 4. Delayed check + one terminal moved away, one left in group + refreshing list: waits without
    // sending list_refreshing, then sends list_unreadable if the reread ends in an error.
    const twoInWt1 = {
      tabsByWorktree: {
        [wt1.id]: [makeTab('tab-p1', 'p1', wt1.id), makeTab('tab-p2', 'p2', wt1.id)],
        [wt2.id]: []
      },
      ptyIdsByTabId: { 'tab-p1': ['p1'], 'tab-p2': ['p2'] },
      terminalLayoutsByTabId: {},
      workspaceSessionReady: true
    }
    const oneLeftInWt1 = {
      tabsByWorktree: {
        [wt1.id]: [makeTab('tab-p2', 'p2', wt1.id)],
        [wt2.id]: [makeTab('tab-p1', 'p1', wt2.id)]
      },
      ptyIdsByTabId: { 'tab-p1': ['p1'], 'tab-p2': ['p2'] },
      terminalLayoutsByTabId: {},
      workspaceSessionReady: true
    }
    inventory = makeInventory([session, session2])
    view.rerender(<Harness active inv={inventory} bindings={twoInWt1} worktrees={[wt1, wt2]} />)
    fireEvent.click(getEndAllButton())
    inventory = makeInventory([session, session2], { rereading: true })
    view.rerender(<Harness active inv={inventory} bindings={oneLeftInWt1} worktrees={[wt1, wt2]} />)
    await finishInspect('idle', 2)
    expect(tracked).toHaveLength(2)
    inventory = makeInventory([session, session2], { sessionsError: true })
    view.rerender(<Harness active inv={inventory} bindings={oneLeftInWt1} worktrees={[wt1, wt2]} />)
    await waitFor(() => expect(tracked).toHaveLength(3))
    expect(killFencedMock).not.toHaveBeenCalled()
    expect(tracked[2]?.props).toEqual({
      result: 'not_started',
      reason: 'list_unreadable',
      asked_first: false
    })

    // 5. Closing panel during check sends nothing.
    inventory = makeInventory([session])
    view.rerender(<Harness active inv={inventory} />)
    fireEvent.click(getEndAllButton())
    await waitFor(() => expect(pendingInspects.length).toBeGreaterThan(0))
    view.rerender(<Harness active={false} inv={inventory} />)
    await finishInspect('idle')
    expect(tracked).toHaveLength(3)

    // 6. Running work triggers confirmation; cancelling (dismissing without confirm) sends nothing.
    view.rerender(<Harness active inv={inventory} />)
    fireEvent.click(getEndAllButton())
    await finishInspect('running')
    await waitFor(() => expect(confirmation).not.toBeNull())
    confirmation = null
    expect(killFencedMock).not.toHaveBeenCalled()
    expect(tracked).toHaveLength(3)

    // 7. Pressing End all again and confirming sends asked_first: true.
    fireEvent.click(getEndAllButton())
    await finishInspect('running')
    await waitFor(() => expect(confirmation).not.toBeNull())
    await act(async () => {
      confirmation!.confirm()
    })
    await waitFor(() => expect(tracked).toHaveLength(4))
    expect(tracked[3]?.props).toEqual({ result: 'all_ended', asked_first: true })

    for (const event of tracked) {
      expect(terminalEndAllFinishedSchema.safeParse(event.props).success).toBe(true)
    }
  })
})
