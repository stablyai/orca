import { expect, it } from 'vitest'
import type { GoogleSetupRun } from '../../../../../../src/shared/google/google-setup-run'
import { mobileGoogleSetupFace } from './mobile-google-setup-face'

const run = (extra: Partial<GoogleSetupRun>): GoogleSetupRun => ({
  id: 'r1',
  botId: 'b1',
  state: 'running',
  mode: 'guide-browser',
  steps: {},
  answers: { path: { values: ['guide-browser'], at: 1 } },
  startedAt: 1,
  updatedAt: 1,
  revision: 1,
  ...extra
})
const ref = { botId: 'b1', runId: 'r1' }

it('asks for the step that waits on the owner, whichever row was written last', () => {
  const waits = run({ steps: { account: { status: 'done' }, project: { status: 'active' } } })
  // After a failure and Continue, the newest row is a progress card.
  expect(mobileGoogleSetupFace(waits, null, { ...ref, card: 'progress' }, null)).toEqual({
    kind: 'step',
    step: 'project'
  })

  const signIn = run({
    steps: { client: { status: 'done' }, connect: { status: 'needs-user' } }
  })
  expect(mobileGoogleSetupFace(signIn, null, { ...ref, card: 'progress' }, null).kind).toBe(
    'connect'
  )
  const botWorks = run({ mode: 'do-it-for-me', steps: { project: { status: 'active' } } })
  expect(mobileGoogleSetupFace(botWorks, null, { ...ref, card: 'progress' }, null).kind).toBe(
    'progress'
  )
})
