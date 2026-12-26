import { describe, expect, it } from 'vitest'
import { PaneStarter } from './restored-pane-start'

const pane = { worktreeId: 'wt', tabId: 'tab-1', leafId: '33333333-3333-4333-8333-333333333333' }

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
})
