import { describe, expect, it } from 'vitest'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import { bindingOf } from '../surface/pane-live-facts'
import {
  PaneStartStatuses,
  isPaneStartHeld,
  paneStartFailure
} from '../surface/pane-start-statuses'
import { RestoredPaneStarter, type RestoredPaneTrigger } from './restored-pane-start'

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
  const starter = new RestoredPaneStarter({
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

describe('RestoredPaneStarter on a held pane', () => {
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
