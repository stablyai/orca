import { describe, expect, it } from 'vitest'
import { bindingOf } from '../surface/pane-live-facts'
import { PaneLaunchStatuses } from '../surface/pane-start-statuses'
import { PaneStarter } from './restored-pane-start'

const pane = { worktreeId: 'wt', tabId: 'tab-1', leafId: '33333333-3333-4333-8333-333333333333' }
const paneKey = `${pane.tabId}:${pane.leafId}`

describe('PaneStarter spent-start invariant and launch status scoping', () => {
  it('a window tab start that ended on its own stays ended; a stop, a resume record or a layout ruling starts it again', async () => {
    const live = new Set<string>()
    let bound: string | undefined
    let resumeRecord = false
    const starts: string[] = []
    const starter = new PaneStarter({
      boundPtyId: () => bound,
      isLive: (id) => live.has(id),
      hasResumeRecord: () => resumeRecord,
      start: async () => {
        const id = `pty-restored-${starts.length + 1}`
        starts.push(id)
        live.add(id)
        bound = id
        return { id }
      }
    })
    const startWindowTab = async (id: string): Promise<void> => {
      await starter.startWith(
        pane,
        async () => {
          live.add(id)
          bound = id
          return { ptyId: id }
        },
        (created) => created.ptyId
      )
      await starter.settled(pane)
    }

    // Slept (its terminal stopped, not ended on its own): a wake or a phone open starts it.
    await startWindowTab('pty-slept')
    live.delete('pty-slept')
    await expect(starter.ensureStarted(pane)).resolves.toEqual({ id: 'pty-restored-1' })

    // Its command ended on its own: a phone open, wake or view miss never runs it again.
    await startWindowTab('pty-exited')
    live.delete('pty-exited')
    starter.noteEndedOnItsOwn('pty-exited')
    await expect(starter.ensureStarted(pane)).resolves.toBeNull()
    expect(starts).toEqual(['pty-restored-1'])
    // Unless the pane keeps a record to resume from, or a layout command ruled it starts.
    resumeRecord = true
    await expect(starter.ensureStarted(pane)).resolves.toEqual({ id: 'pty-restored-2' })
    resumeRecord = false
    live.delete('pty-restored-2')
    bound = 'pty-exited'
    await expect(starter.ensureStarted(pane, { byLayoutCommand: true })).resolves.toEqual({
      id: 'pty-restored-3'
    })

    // Restart via layout command clears the dead window start and tracks the replacement ID so a
    // restarted pane is neither poisoned by the prior dead ID when unbound nor infinitely re-run if it fails again.
    live.delete('pty-restored-3')
    starter.forget('pty-restored-3')
    starter.forget('pty-exited')
    bound = undefined
    expect(starter.isSpent(pane, bound)).toBe(false)
    await expect(
      starter.ensureStarted(pane, { byLayoutCommand: true, trackAsWindowStart: true })
    ).resolves.toEqual({ id: 'pty-restored-4' })
    live.delete('pty-restored-4')
    starter.noteEndedOnItsOwn('pty-restored-4')
    expect(starter.isSpent(pane, 'pty-restored-4')).toBe(true)

    // A refused tab (main no longer holds it) leaves nothing spent.
    bound = undefined
    const refusedPane = { ...pane, leafId: '44444444-4444-4444-8444-444444444444' }
    let held = false
    const refusing = new PaneStarter({
      boundPtyId: () => (held ? undefined : null),
      isLive: () => false,
      start: async () => ({ id: 'pty-after-refusal' })
    })
    await expect(
      refusing.startWith(
        refusedPane,
        () => Promise.reject(new Error('tab_exists')),
        () => null
      )
    ).rejects.toThrow('tab_exists')
    held = true
    expect(refusing.isSpent(refusedPane)).toBe(false)
  })

  it('another start forgets closed panes but never an open one still connecting, which would start twice', async () => {
    const live = new Set<string>()
    const closed = new Set<string>()
    const restarted: string[] = []
    const starter = new PaneStarter({
      // Open panes have no bind written yet.
      boundPtyId: ({ tabId }) => (closed.has(tabId) ? null : undefined),
      isLive: (id) => live.has(id),
      start: async ({ tabId }) => {
        restarted.push(tabId)
        return { id: `pty-again-${tabId}` }
      }
    })
    const paneOf = (tabId: string) => ({
      worktreeId: 'wt',
      tabId,
      leafId: crypto.randomUUID()
    })
    const startWindowTab = async (target: ReturnType<typeof paneOf>): Promise<void> => {
      await starter.startWith(
        target,
        async () => `pty-${target.tabId}`,
        (id) => id
      )
      await starter.settled(target)
    }
    const connecting = paneOf('connecting')
    await startWindowTab(connecting)
    await startWindowTab(paneOf('closed'))
    closed.add('closed')
    await startWindowTab(paneOf('next'))

    expect([...starter['started'].values()].map(({ pty }) => pty.id)).toEqual([
      'pty-connecting',
      'pty-next'
    ])
    live.add('pty-connecting')
    await expect(starter.ensureStarted(connecting)).resolves.toEqual({ id: 'pty-connecting' })
    expect(restarted).toEqual([])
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
