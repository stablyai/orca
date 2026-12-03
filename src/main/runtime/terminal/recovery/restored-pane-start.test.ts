import { describe, expect, it } from 'vitest'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import { bindingOf } from '../surface/pane-live-facts'
import {
  PaneStartStatuses,
  isPaneStartHeld,
  paneStartFailure
} from '../surface/pane-start-statuses'
import { PaneStarter, type RestoredPaneTrigger } from './restored-pane-start'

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
    const attach = starter.settled(paneKey).then(() => {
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
    await starter.settled(paneKey)
    expect(starter.isSpent(pane)).toBe(true)
    await expect(starter.ensureStarted(pane)).resolves.toBeNull()
  })

  it('single-flights concurrent first-view starts from two windows on the same pane with no orphan', async () => {
    const live = new Set<string>()
    let bound: string | undefined
    const starts: string[] = []
    let finishSpawn!: (id: string) => void
    const starter = new PaneStarter({
      boundPtyId: () => bound,
      isLive: (id) => live.has(id),
      start: () =>
        new Promise<{ id: string }>((resolve) => {
          starts.push('spawn')
          finishSpawn = (id: string) => {
            live.add(id)
            bound = id
            resolve({ id })
          }
        })
    })

    // Window 1 and Window 2 both mount the same sleeping pane and request first-view wake at once.
    const window1Start = starter.ensureStarted(pane, { targetsHost: true })
    const window2Start = starter.ensureStarted(pane, { targetsHost: true })
    // A window-tab start racing the in-flight restore is declined rather than spawning an orphan.
    expect(
      starter.startWith(
        pane,
        async () => ({ ptyId: 'pty-orphan' }),
        (created) => created.ptyId
      )
    ).toBeNull()

    await Promise.resolve()
    expect(starts).toEqual(['spawn'])

    finishSpawn('pty-shared-1')
    const [res1, res2] = await Promise.all([window1Start, window2Start])
    expect(res1).toEqual({ id: 'pty-shared-1' })
    expect(res2).toEqual({ id: 'pty-shared-1' })
    expect(starts).toEqual(['spawn'])
    expect(starter.liveStart(paneKey)).toBe('pty-shared-1')
  })
})
