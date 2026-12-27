// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { createWebOnboardingApi } from '@/web/preload-api/app/web-onboarding-api'
import { getDefaultOnboardingState } from '../../../../shared/onboarding/onboarding-defaults'
import { markOnboardingProjectAdded } from '@/store/onboarding/onboarding-project-checklist'
import { showOnboardingFromRenderer } from './show-onboarding-event'
import { persistStep } from './use-onboarding-flow-persistence'

vi.mock('@/diagnostics/telemetry/telemetry', () => ({ track: vi.fn() }))

const KEY = 'orca.web.onboarding.v1'
const saved = () => JSON.parse(localStorage.getItem(KEY)!)
// One API instance stands for one tab; localStorage is shared.
const newTab = () => createWebOnboardingApi().onboarding!
const enter = (tab: ReturnType<typeof newTab>) => vi.stubGlobal('api', { onboarding: tab })

beforeEach(() => localStorage.clear())

it("keeps a tab open and another tab's saved ending unchanged", async () => {
  const [a, b] = [newTab(), newTab()]
  enter(a)
  await showOnboardingFromRenderer()
  enter(b)
  await showOnboardingFromRenderer()
  await markOnboardingProjectAdded('addedRepo')
  const ending = { closedAt: 2000, outcome: 'completed', lastCompletedStep: 5 } as const
  await b.update({ ...ending, checklist: { dismissed: false } })

  enter(a)
  expect((await persistStep(2)).closedAt).toBeNull()
  expect(saved()).toMatchObject({ ...ending, checklist: { addedRepo: true, dismissed: false } })
  await persistStep(1, true)
  await markOnboardingProjectAdded('addedFolder')
  const facts = { addedRepo: true, addedFolder: true, choseAgent: true, dismissed: false }
  expect(saved()).toMatchObject({ ...ending, checklist: facts })
})

it('closes a record an older build left open', async () => {
  localStorage.setItem(KEY, JSON.stringify(getDefaultOnboardingState()))
  enter(newTab())
  await markOnboardingProjectAdded('addedRepo')
  expect(saved()).toMatchObject({
    closedAt: expect.any(Number),
    outcome: 'dismissed',
    checklist: { addedRepo: true, dismissed: true }
  })
})
