import { describe, expect, it } from 'vitest'
import { bindingOf } from '../surface/pane-live-facts'
import { PaneLaunchStatuses } from '../surface/pane-start-statuses'
import { PaneStarter } from './restored-pane-start'

const pane = { worktreeId: 'wt', tabId: 'tab-1', leafId: '33333333-3333-4333-8333-333333333333' }
const paneKey = `${pane.tabId}:${pane.leafId}`

describe('PaneStarter consumed-start invariant and launch status scoping', () => {
  it('does not re-start a consumed exited pane on ensureStarted (e.g. phone open), until forget()', async () => {
    const live = new Set<string>()
    let bound: string | undefined
    const starts: string[] = []
    const starter = new PaneStarter({
      boundPtyId: () => bound,
      isLive: (id) => live.has(id),
      start: async () => {
        const id = `pty-restored-${starts.length + 1}`
        starts.push(id)
        live.add(id)
        bound = id
        return { id }
      }
    })

    const initial = starter.startWith(
      pane,
      async () => {
        live.add('pty-initial')
        bound = 'pty-initial'
        return { ptyId: 'pty-initial' }
      },
      (created) => created.ptyId
    )
    await expect(initial).resolves.toEqual({ ptyId: 'pty-initial' })
    await starter.settled(paneKey)
    expect(starter.isConsumed(paneKey)).toBe(true)

    // The command main started exits; no user restart or daemon restart happened.
    live.delete('pty-initial')

    // A phone or external trigger calling ensureStarted on the consumed exited pane must not re-run it.
    await expect(starter.ensureStarted(pane)).resolves.toBeNull()
    expect(starts).toEqual([])

    // Once forgotten (daemon restart or explicit restartPane), ensureStarted starts one fresh terminal.
    starter.forget('pty-initial')
    await expect(starter.ensureStarted(pane)).resolves.toEqual({ id: 'pty-restored-1' })
    expect(starts).toEqual(['pty-restored-1'])
  })

  it('keeps launchStatus while the started terminal stays bound and drops it once rebound after restart', () => {
    const notifications: string[] = []
    const launchStatuses = new PaneLaunchStatuses((key) => notifications.push(key))
    const status = { agent: 'command-code' as const, prompt: 'INITIAL_PROMPT' }

    launchStatuses.set(paneKey, status, { ptyId: 'pty-1' })
    expect(notifications).toEqual([paneKey])

    // Unbound pane does not expose the status before the awaited terminal binds.
    expect(launchStatuses.get(paneKey, bindingOf({}))).toBeNull()
    // Bound to the started terminal: visible on initial publish and subsequent reloads.
    expect(launchStatuses.get(paneKey, bindingOf({ ptyId: 'pty-1', ptyGeneration: 1 }))).toEqual(
      status
    )
    expect(launchStatuses.get(paneKey, bindingOf({ ptyId: 'pty-1', ptyGeneration: 1 }))).toEqual(
      status
    )

    // Restart or daemon restart binds a new terminal: stale initial status expires.
    expect(launchStatuses.get(paneKey, bindingOf({ ptyId: 'pty-2', ptyGeneration: 2 }))).toBeNull()
    expect(launchStatuses.peek(paneKey)).toBeNull()
  })
})
