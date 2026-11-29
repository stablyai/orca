import { expect, it, vi } from 'vitest'

const netFetch = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ net: { fetch: netFetch } }))

import { postFeedback } from './feedback-request'

it('refuses to post feedback while upstream feedback is unconfigured', async () => {
  await expect(
    postFeedback('https://orca.dev/v1/feedback', {
      feedback: 'hello',
      submissionType: 'feedback',
      githubLogin: null,
      githubEmail: null,
      appVersion: '0.0.0',
      platform: 'linux',
      osRelease: 'test',
      arch: 'x64'
    })
  ).rejects.toThrow('Feedback submission is not configured for this build.')
  expect(netFetch).not.toHaveBeenCalled()
})
