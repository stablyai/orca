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
    step: 'project',
    blocker: null
  })

  // The client can be in place while an earlier step waits again, under a sign-in row.
  const waitsAgain = run({
    steps: { client: { status: 'done' }, project: { status: 'needs-user' } }
  })
  expect(mobileGoogleSetupFace(waitsAgain, null, { ...ref, card: 'connect' }, null)).toEqual({
    kind: 'step',
    step: 'project',
    blocker: null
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

it('takes no change to a choice once the bot is at work in Google Cloud', () => {
  const services = { services: { values: ['gmail'], at: 1 } }
  const face = (project: 'pending' | 'active') =>
    mobileGoogleSetupFace(
      run({
        mode: 'do-it-for-me',
        steps: { project: { status: project } },
        answers: { path: { values: ['do-it-for-me'], at: 1 }, ...services }
      }),
      null,
      { ...ref, card: 'progress' },
      'services'
    ).kind
  expect(face('pending')).toBe('services')
  expect(face('active')).toBe('progress')
})
