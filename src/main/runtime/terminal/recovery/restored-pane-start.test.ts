import { describe, expect, it } from 'vitest'
import { withBoundPane } from '../layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { PaneStarter } from './restored-pane-start'

const pane = { worktreeId: 'wt', tabId: 'tab', leafId: '11111111-1111-4111-8111-111111111111' }
const paneKey = `${pane.tabId}:${pane.leafId}`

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

describe('a resume the host puts off', () => {
  const deferral = 'terminal_spawn_deferred:live_cap'

  function savedCodexPane() {
    const { runtime, store, session, spawn } = setupLayoutOwnerRuntime()
    const saved = { ...pane, worktreeId: WORKTREE_ID }
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...withBoundPane(session(), { ...saved, ptyId: 'pty-before-restart' }),
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: {
          paneKey,
          tabId: pane.tabId,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: { key: 'session_id', id: 'saved-conversation' },
          prompt: 'review',
          state: 'working',
          origin: 'live',
          updatedAt: 1,
          capturedAt: 1
        }
      }
    })
    const statuses: unknown[] = []
    const { startStatuses } = runtime.parts.records.paneStarts
    const set = startStatuses.set.bind(startStatuses)
    startStatuses.set = (key, fact, awaits) => {
      statuses.push(fact)
      set(key, fact, awaits)
    }
    spawn.mockRejectedValueOnce(new Error(deferral))
    return { restoredPanes: runtime.parts.restoredPanes, saved, spawn, statuses, runtime }
  }

  it('sleeps after an automatic start, and opening the pane resumes its conversation', async () => {
    const { restoredPanes, saved, spawn, statuses, runtime } = savedCodexPane()

    await expect(
      restoredPanes.ensureRestoredPaneStarted(saved, { automatic: true })
    ).rejects.toThrow(deferral)
    // Never failed in between: a view waiting on the start would keep that error.
    expect(statuses).not.toContainEqual(expect.objectContaining({ status: 'failed' }))
    expect(runtime.startStatusOf(paneKey)).toEqual({ status: 'sleeping', reason: deferral })

    await expect(restoredPanes.ensureRestoredPaneStarted(saved)).resolves.toMatchObject({
      id: 'pty-1'
    })
    expect(spawn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        spawnIntent: 'user-resume',
        resumeProviderSession: expect.objectContaining({ id: 'saved-conversation' })
      })
    )
    expect(runtime.startStatusOf(paneKey)).toBeNull()
  })

  it("shows why a user's own start did not run", async () => {
    const { restoredPanes, saved, runtime } = savedCodexPane()

    await expect(restoredPanes.ensureRestoredPaneStarted(saved)).rejects.toThrow(deferral)
    expect(runtime.startStatusOf(paneKey)).toEqual({ status: 'failed', reason: deferral })
  })

  it.each([
    { joins: 'an automatic start', first: { automatic: true }, starts: [true, undefined] },
    { joins: "another user's start", first: {}, starts: [undefined] }
  ])('a user start that joins $joins runs $starts.length start(s)', async ({ first, starts }) => {
    const ran: unknown[] = []
    const starter = new PaneStarter({
      boundPtyId: () => undefined,
      isLive: () => false,
      start: async (_pane, _plan, trigger) => {
        ran.push(trigger.automatic)
        if (ran.length === 1) {
          throw new Error(deferral)
        }
        return { id: 'pty-user' }
      }
    })
    const results = await Promise.allSettled([
      starter.ensureStarted(pane, first),
      starter.ensureStarted(pane, { byLayoutCommand: true })
    ])
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      starts.length === 2 ? 'fulfilled' : 'rejected'
    ])
    expect(ran).toEqual(starts)
  })
})
