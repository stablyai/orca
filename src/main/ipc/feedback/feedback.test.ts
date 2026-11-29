import { expect, it, vi } from 'vitest'

const postFeedback = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  app: { getVersion: () => '1.4.214' },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))
vi.mock('./feedback-request', () => ({
  FEEDBACK_API_URL: 'https://example.invalid/v1/feedback',
  errorFailure: (error: unknown) => ({ status: null, error: String(error) }),
  messageFromError: (error: unknown) => String(error),
  postFeedback,
  responseFailure: (response: { status: number }) => ({
    status: response.status,
    error: `status ${response.status}`
  })
}))

import { submitFeedback } from './feedback'

it('does not send general feedback or crash reports while upstream feedback is unconfigured', async () => {
  const feedback = await submitFeedback({
    feedback: 'product feedback',
    submitAnonymously: true,
    githubLogin: null,
    githubEmail: null
  })
  const crash = await submitFeedback({
    feedback: 'crash report details',
    submissionType: 'crash',
    submitAnonymously: true,
    githubLogin: null,
    githubEmail: null,
    diagnosticBundle: {
      bundleSubmissionId: 'submission',
      content: '{}\n',
      bytes: 3,
      spanCount: 1
    }
  })

  expect(feedback).toEqual({
    ok: false,
    status: null,
    error: 'Feedback submission is not configured for this build.'
  })
  expect(crash).toEqual(feedback)
  expect(postFeedback).not.toHaveBeenCalled()
})
