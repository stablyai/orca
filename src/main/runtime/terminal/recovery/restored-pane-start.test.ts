import { describe, expect, it } from 'vitest'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import { bindingOf } from '../surface/pane-live-facts'
import {
  PaneStartStatuses,
  isPaneStartHeld,
  paneStartFailure
} from '../surface/pane-start-statuses'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { terminalTab } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { panesBoundToAnotherWorkspace } from './foreign-pane-bindings'
import {
  PaneStarter,
  type RestoredPaneStartPlan,
  type RestoredPaneTrigger
} from './restored-pane-start'

const pane = { worktreeId: 'wt', tabId: 'tab', leafId: '11111111-1111-4111-8111-111111111111' }
const paneKey = `${pane.tabId}:${pane.leafId}`

function heldPaneStarter() {
  const world: { newerDaemonHolding: boolean; bound: string | undefined } = {
    newerDaemonHolding: true,
    bound: 'pty-old'
  }
  const changes: string[] = []
  const statuses = new PaneStartStatuses(() => changes.push(String(statuses.peek(paneKey)?.status)))
  const starts: RestoredPaneTrigger[] = []
  const starter = new PaneStarter({
    boundPtyId: () => world.bound,
    isLive: () => false,
    isHeld: (_pane, bound) => isPaneStartHeld(statuses, paneKey, bound, world.newerDaemonHolding),
    starting: () => statuses.set(paneKey, { status: 'starting' }),
    failed: (_pane, error) => statuses.set(paneKey, paneStartFailure(error)),
    start: async (_pane, _plan, trigger) => {
      starts.push(trigger)
      return { id: 'pty-new' }
    }
  })
  statuses.set(paneKey, paneStartFailure(new Error(NEWER_DAEMON_HOLD_ERROR)))
  // Published once on its held terminal, as the layout stream does.
  expect(statuses.get(paneKey, bindingOf({ ptyId: 'pty-old', ptyGeneration: 1 }))?.status).toBe(
    'held'
  )
  changes.length = 0
  return { starter, statuses, changes, starts, world }
}

const automatic = { automatic: true }

describe('PaneStarter on a held pane', () => {
  it('leaves the held status untouched on automatic polls, and starts on a user Reopen', async () => {
    const { starter, statuses, changes, starts } = heldPaneStarter()

    for (let poll = 0; poll < 3; poll += 1) {
      await expect(starter.ensureStarted(pane, automatic)).rejects.toThrow(NEWER_DAEMON_HOLD_ERROR)
    }
    expect(changes).toEqual([])
    expect(starts).toEqual([])
    expect(statuses.peek(paneKey)?.status).toBe('held')

    await expect(starter.ensureStarted(pane)).resolves.toEqual({ id: 'pty-new' })
    expect(changes).toEqual(['starting'])
    expect(starts).toEqual([{}])
  })

  it('starts on an automatic trigger once the newer build no longer holds terminals', async () => {
    const { starter, starts, world } = heldPaneStarter()
    // A reopen for other panes stopped the newer service; this pane still shows held.
    world.newerDaemonHolding = false

    await expect(starter.ensureStarted(pane, automatic)).resolves.toEqual({ id: 'pty-new' })
    expect(starts).toEqual([automatic])
  })

  it('starts on an automatic trigger once the pane is bound to another terminal', async () => {
    const { starter, starts, world } = heldPaneStarter()
    world.bound = 'pty-other'

    await expect(starter.ensureStarted(pane, automatic)).resolves.toEqual({ id: 'pty-new' })
    expect(starts).toEqual([automatic])
  })
})

describe('PaneStarter.startWith', () => {
  it('is the one start of its pane: others join it, an attach waits for it, it settles consumed', async () => {
    const live = new Set<string>()
    const starts: string[] = []
    const shown: string[] = []
    const starter = new PaneStarter({
      boundPtyId: () => undefined,
      isLive: (id) => live.has(id),
      starting: () => shown.push('starting'),
      startEnded: () => shown.push('ended'),
      start: async () => {
        starts.push('restore')
        return { id: 'pty-restored' }
      }
    })
    let finish!: () => void
    const windowTab = starter.startWith(
      pane,
      () =>
        new Promise<{ ptyId: string }>((resolve) => {
          finish = () => {
            live.add('pty-tab')
            resolve({ ptyId: 'pty-tab' })
          }
        }),
      (created) => created.ptyId
    )
    expect(
      starter.startWith(
        pane,
        async () => ({ ptyId: 'second' }),
        (c) => c.ptyId
      )
    ).toBeNull()
    const joined = starter.ensureStarted(pane)
    let attached = false
    const attach = starter.settled(pane).then(() => {
      attached = true
    })
    await Promise.resolve()
    expect(attached).toBe(false)
    // Shown starting at once, so a view that reloads meanwhile waits instead of starting it.
    expect(shown).toEqual(['starting'])

    finish()
    await expect(windowTab).resolves.toEqual({ ptyId: 'pty-tab' })
    await expect(joined).resolves.toEqual({ id: 'pty-tab' })
    await attach
    expect(starter.liveStart(paneKey)).toBe('pty-tab')
    expect(starts).toEqual([])
    expect(shown).toEqual(['starting', 'ended'])
  })

  it('a failed start is spent too: nothing runs its startup again on its own', async () => {
    const starter = new PaneStarter({
      boundPtyId: () => undefined,
      isLive: () => false,
      start: async () => ({ id: 'pty-restored' })
    })
    const failed = starter.startWith(
      pane,
      () => Promise.reject(new Error('spawn ENOENT')),
      () => null
    )
    await expect(failed).rejects.toThrow('spawn ENOENT')
    await starter.settled(pane)
    expect(starter.isSpent(pane)).toBe(true)
    await expect(starter.ensureStarted(pane)).resolves.toBeNull()
  })
})

describe('PaneStarter stale sleeping status on a live pane', () => {
  it('clears sleeping status instead of leaving startPane in a noop loop when the bound terminal is live', async () => {
    const statuses = new PaneStartStatuses(() => {})
    statuses.set(paneKey, { status: 'sleeping' })
    const starts: string[] = []
    const starter = new PaneStarter({
      boundPtyId: () => 'pty-live',
      isLive: (id) => id === 'pty-live',
      starting: () => statuses.set(paneKey, { status: 'starting' }),
      clearStatus: () => statuses.clear(paneKey),
      start: async () => {
        starts.push('spawn')
        return { id: 'pty-new' }
      }
    })

    await expect(starter.ensureStarted(pane, { byLayoutCommand: true })).resolves.toEqual({
      id: 'pty-live'
    })
    expect(starts).toEqual([])
    expect(statuses.peek(paneKey)).toBeNull()
  })

  it('ends starting status when ensureStarted adopts an existing bound terminal without rebinding', async () => {
    const statuses = new PaneStartStatuses(() => {})
    statuses.set(paneKey, { status: 'sleeping' })
    const live = new Set<string>()
    const starter = new PaneStarter({
      boundPtyId: () => 'pty-surviving',
      isLive: (id) => live.has(id),
      starting: () => statuses.set(paneKey, { status: 'starting' }),
      failed: (_pane, error) => statuses.set(paneKey, paneStartFailure(error)),
      startEnded: () => {
        if (statuses.peek(paneKey)?.status === 'starting') {
          statuses.clear(paneKey)
        }
      },
      clearStatus: () => statuses.clear(paneKey),
      start: async () => {
        live.add('pty-surviving')
        return { id: 'pty-surviving' }
      }
    })

    await expect(starter.ensureStarted(pane, { byLayoutCommand: true })).resolves.toEqual({
      id: 'pty-surviving'
    })
    expect(statuses.peek(paneKey)).toBeNull()
  })

  it('preserves failed status when ensureStarted rejects', async () => {
    const statuses = new PaneStartStatuses(() => {})
    const starter = new PaneStarter({
      boundPtyId: () => 'pty-dead',
      isLive: () => false,
      starting: () => statuses.set(paneKey, { status: 'starting' }),
      failed: (_pane, error) => statuses.set(paneKey, paneStartFailure(error)),
      startEnded: () => {
        if (statuses.peek(paneKey)?.status === 'starting') {
          statuses.clear(paneKey)
        }
      },
      clearStatus: () => statuses.clear(paneKey),
      start: async () => {
        throw new Error('spawn ENOENT')
      }
    })

    await expect(starter.ensureStarted(pane, { byLayoutCommand: true })).rejects.toThrow(
      'spawn ENOENT'
    )
    expect(statuses.peek(paneKey)).toEqual({ status: 'failed', reason: 'spawn ENOENT' })
  })
})

describe('PaneStarter restart during a start', () => {
  // restartPane's own start, and a startPane retiresBinding turned into a restart.
  it.each([
    { byLayoutCommand: true, trackAsWindowStart: true },
    { byLayoutCommand: true }
  ] as const)(
    'starts a replacement instead of adopting the in-flight terminal it stopped (#73557): %o',
    async (restartTrigger) => {
      const spawned = ['pty-resumed', 'pty-replacement']
      let finishResume!: () => void
      const starter = new PaneStarter({
        boundPtyId: () => undefined,
        // The stopped terminal has not reported its exit yet.
        isLive: () => true,
        start: () => {
          const id = spawned.shift() ?? 'pty-extra'
          return id === 'pty-resumed'
            ? new Promise((resolve) => (finishResume = () => resolve({ id })))
            : Promise.resolve({ id })
        }
      })
      const resume = starter.ensureStarted(pane, { byLayoutCommand: true })
      await Promise.resolve()
      starter.forget('pty-resumed')
      const restart = starter.ensureStarted(pane, restartTrigger)

      finishResume()
      await expect(resume).resolves.toEqual({ id: 'pty-resumed' })
      await expect(restart).resolves.toEqual({ id: 'pty-replacement' })
      expect(starter.liveStart(paneKey)).toBe('pty-replacement')
    }
  )
})

it('shares a start across Windows spellings of the same worktree', async () => {
  const { starter, starts } = heldPaneStarter()
  const opened = await Promise.all(
    ['repo::C:/Work/App', 'repo::c:\\work\\app'].map((worktreeId) =>
      starter.ensureStarted({ ...pane, worktreeId })
    )
  )
  expect(starts).toHaveLength(1)
  expect(opened).toEqual([{ id: 'pty-new' }, { id: 'pty-new' }])
})

describe('a moved local workspace on restore', () => {
  const movedId = 'repo-1::/Users/dev/new'
  const priorOf = (id: string) => (id === movedId ? ['repo-1::/Users/dev/old'] : undefined)
  const movedPty = 'repo-1::/Users/dev/old@@a1b2c3d4'
  const otherPty = 'repo-1::/Users/dev/other@@a1b2c3d4'
  const movedLeaf = '22222222-2222-4222-8222-222222222222'
  const otherLeaf = '33333333-3333-4333-8333-333333333333'

  it('keeps the terminal minted under its prior id and still rejects another workspace terminal', async () => {
    const bindings: Record<string, string> = { [movedLeaf]: movedPty, [otherLeaf]: otherPty }
    const session = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [movedId]: [terminalTab('tab-0', movedId, null, movedPty)] },
      terminalLayoutsByTabId: {
        'tab-0': { root: null, activeLeafId: null, expandedLeafId: null, ptyIdsByLeafId: bindings }
      }
    }
    expect(panesBoundToAnotherWorkspace(session, priorOf)).toEqual([
      { worktreeId: movedId, tabId: 'tab-0', leafId: otherLeaf, ptyId: otherPty }
    ])

    const plans: RestoredPaneStartPlan[] = []
    const starter = new PaneStarter({
      boundPtyId: (target) => bindings[target.leafId],
      isLive: () => true,
      priorWorktreeIds: (target) => priorOf(target.worktreeId),
      start: async (_pane, plan) => {
        plans.push(plan)
        return { id: 'pty-new' }
      }
    })
    const at = (leafId: string) => ({ worktreeId: movedId, tabId: 'tab-0', leafId })
    await expect(starter.ensureStarted(at(movedLeaf))).resolves.toEqual({ id: movedPty })
    await expect(starter.ensureStarted(at(otherLeaf))).resolves.toEqual({ id: 'pty-new' })
    expect(plans).toEqual([{}])
  })
})
