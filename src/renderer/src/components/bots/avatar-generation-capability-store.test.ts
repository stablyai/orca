// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AvatarGenerationCapability } from '../../../../shared/avatar-generation/avatar-generation-contract'
import type * as StoreModule from './avatar-generation-capability-store'

type Store = typeof StoreModule
type Answer = { resolve: (found: AvatarGenerationCapability) => void }

const READY: AvatarGenerationCapability = { agents: [{ agent: 'codex', status: 'ready' }] }
const NONE: AvatarGenerationCapability = { agents: [] }

let store: Store

// Each probe main is asked for waits until the test answers it, in the order they were asked.
function stubMain(): Answer[] {
  const answers: Answer[] = []
  vi.stubGlobal('api', {
    avatarGeneration: {
      capability: () =>
        new Promise<AvatarGenerationCapability>((resolve) => answers.push({ resolve }))
    }
  })
  return answers
}

// Lets an answer's handlers (and a follow-up probe they start) run; no timers involved.
async function settled(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
  }
}

// The store is app-wide: each test starts from a fresh copy of it, as at launch.
beforeEach(async () => {
  vi.resetModules()
  store = await import('./avatar-generation-capability-store')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('never lets a probe started before a run outcome overwrite it', async () => {
  const answers = stubMain()
  store.refreshAvatarCapability()
  answers[0]?.resolve(READY)
  await settled()

  store.refreshAvatarCapability()
  store.setAvatarAgentStatus('codex', 'signed-out')
  answers[1]?.resolve(READY)
  await settled()

  expect(store.readAvatarCapability()).toEqual([{ agent: 'codex', status: 'signed-out' }])
})

it('answers Check again behind a quiet probe with the probe after it, not the quiet one', async () => {
  const answers = stubMain()
  store.refreshAvatarCapability()
  store.refreshAvatarCapability({ fresh: true })

  // The quiet probe's possibly cached answer is dropped, and Check again is still checking.
  answers[0]?.resolve(NONE)
  await settled()
  expect(store.readAvatarCapability()).toBeNull()
  expect(store.readAvatarCapabilityChecking()).toBe(true)

  answers[1]?.resolve(READY)
  await settled()
  expect(store.readAvatarCapability()).toEqual(READY.agents)
  expect(store.readAvatarCapabilityChecking()).toBe(false)
})

it('answers a check asked while another is out with a probe started after it', async () => {
  const answers = stubMain()
  store.refreshAvatarCapability()
  answers[0]?.resolve(READY)
  await settled()

  // Check again is out when a run finds its agent gone and asks again.
  store.refreshAvatarCapability({ fresh: true })
  store.refreshAvatarCapability({ fresh: true })

  // The probe started before that still says ready; the one after it, that the agent is gone.
  answers[1]?.resolve(READY)
  await settled()
  expect(store.readAvatarCapabilityChecking()).toBe(true)
  answers[2]?.resolve(NONE)
  await settled()

  expect(store.readAvatarCapability()).toEqual([])
  expect(store.readAvatarCapabilityChecking()).toBe(false)
})

it('passes fresh to bypass main cache when rechecking, including behind a quiet probe', async () => {
  let cached: AvatarGenerationCapability = NONE
  let live: AvatarGenerationCapability = NONE
  const pending: { fresh: boolean; resolve: () => void }[] = []
  vi.stubGlobal('api', {
    avatarGeneration: {
      capability: (options?: { fresh?: boolean }) =>
        new Promise<AvatarGenerationCapability>((resolve) => {
          const fresh = options?.fresh === true
          pending.push({
            fresh,
            resolve: () => {
              if (fresh) {
                cached = live
              }
              resolve(fresh ? live : cached)
            }
          })
        })
    }
  })

  // Quiet check caches empty; then codex becomes ready on disk while cache stays stale.
  store.refreshAvatarCapability()
  pending[0]?.resolve()
  await settled()
  expect(store.readAvatarCapability()).toEqual([])

  live = READY
  store.refreshAvatarCapability()
  store.refreshAvatarCapability({ fresh: true })

  pending[1]?.resolve()
  await settled()
  expect(store.readAvatarCapability()).toEqual([])
  expect(store.readAvatarCapabilityChecking()).toBe(true)

  pending[2]?.resolve()
  await settled()
  expect(store.readAvatarCapability()).toEqual([{ agent: 'codex', status: 'ready' }])
  expect(store.readAvatarCapabilityChecking()).toBe(false)
})
