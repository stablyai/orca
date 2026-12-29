import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SPAWN_ADMISSION_LIMITS,
  type SpawnRequestFacts
} from '#shared/terminal/pty/admission/spawn-admission-contract'
import { TerminalSpawnGate } from '../../../daemon/admission/terminal-spawn-gate'
import { paneStartFailure } from '../surface/pane-start-statuses'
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

it('reports the hard cap to a user even when their resume is paced as automatic', async () => {
  const gate = new TerminalSpawnGate({
    log: () => {},
    mode: 'enforce',
    now: () => 0,
    resolveMaximum: () => 1,
    limits: { ...DEFAULT_SPAWN_ADMISSION_LIMITS, userResumeBucketCapacity: 1 }
  })
  const resume: SpawnRequestFacts = {
    clientId: 'desktop',
    declaredIntent: 'user-resume',
    hasAgentSessionClaim: true,
    hasHistorySeed: false,
    deadlineAt: 1000
  }
  const first = await gate.admit(resume)
  first.commit('live', true)
  const cap = expect.objectContaining({ code: 'terminal_host_cap', inUse: 1, limit: 1 })
  expect(() => gate.admit({ ...resume, clientId: 'other' })).toThrow(cap)
  expect(() => gate.admit(resume)).toThrow(cap)
  const deferred = Promise.resolve().then(() =>
    gate.admit({ ...resume, declaredIntent: 'automatic-restore' })
  )
  await expect(deferred.catch(paneStartFailure)).resolves.toEqual({ status: 'sleeping' })
  gate.onSessionExit('live')
  const retry = await gate.admit(resume)
  expect(retry.charge).toBe('automatic')
  retry.abandon()
})
