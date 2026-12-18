// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTestStore } from '../../testing/app-store-test-fixture'

function stubGh(overrides: Record<string, unknown>): void {
  vi.stubGlobal('api', { ...window.api, gh: { ...window.api?.gh, ...overrides } })
}

describe('GitHub comment IPC failure', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns the post reason without Electron’s invoke wrapper', async () => {
    stubGh({
      addIssueComment: vi
        .fn()
        .mockRejectedValue(
          new Error("Error invoking remote method 'gh:addIssueComment': Error: Bad credentials")
        )
    })

    const result = await createTestStore().getState().addPRConversationComment('/repo', 1, 'hi', {})

    expect(result).toEqual({ ok: false, error: 'Bad credentials' })
  })

  it('returns the reply reason without Electron’s invoke wrapper', async () => {
    stubGh({
      addPRReviewCommentReply: vi
        .fn()
        .mockRejectedValue(
          new Error(
            "Error invoking remote method 'gh:addPRReviewCommentReply': Error: Review thread not found"
          )
        )
    })

    const result = await createTestStore()
      .getState()
      .addPRReviewCommentReply('/repo', 1, 123, 'hi', {})

    expect(result).toEqual({ ok: false, error: 'Review thread not found' })
  })
})
