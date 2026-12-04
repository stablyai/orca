import { describe, expect, it, vi } from 'vitest'
import {
  StructuredSessionTeardownRefusedError,
  STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND
} from '../../../../../../shared/worktree/removal/structured-session-teardown-refusal'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { dispatchWorktreeRemoval } from './dispatch-worktree-removal'

const REPO_ID = 'repo-1'
const WORKTREE_ID = `${REPO_ID}::/tmp/repo-1-feature`

// The listing refresh succeeds and the row is absent: lost-reply recovery would call this a completed delete.
function dispatchAgainstEmptyListing(remove: () => Promise<unknown>) {
  Object.defineProperty(globalThis, 'window', {
    value: { api: { worktrees: { remove: vi.fn(remove) } } },
    configurable: true,
    writable: true
  })
  const store = createTestStore()
  seedStore(store, {
    repos: [
      { id: REPO_ID, path: '/tmp/repo-1', displayName: 'repo-1', badgeColor: '#000', addedAt: 0 }
    ],
    worktreesByRepo: { [REPO_ID]: [] },
    fetchWorktrees: vi.fn().mockResolvedValue(true)
  })
  return dispatchWorktreeRemoval({
    worktreeId: WORKTREE_ID,
    hostId: 'local',
    force: false,
    skipArchive: true,
    get: store.getState,
    target: { kind: 'local' },
    options: undefined,
    assertCurrent: () => {}
  })
}

const TRIGGERS = ['request timed out', 'connection interrupted', 'remote runtime connection closed']

describe('dispatchWorktreeRemoval reply decoding', () => {
  it('treats a thrown transport timeout as a lost reply (baseline for the cases below)', async () => {
    await expect(
      dispatchAgainstEmptyListing(async () => {
        throw new Error('request timed out')
      })
    ).resolves.toEqual({})
  })

  it('never treats a proven refusal as a lost reply', async () => {
    for (const observation of ['live', 'unverifiable'] as const) {
      for (const trigger of TRIGGERS) {
        const message = `Refusing to remove worktree with running agent sessions: ${trigger}`
        const outcome = dispatchAgainstEmptyListing(async () => ({
          refused: { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation },
          message
        }))
        await expect(outcome).rejects.toBeInstanceOf(StructuredSessionTeardownRefusedError)
        await expect(outcome).rejects.toMatchObject({ message, data: { observation } })
      }
    }
  })

  it('fails a malformed tagged reply with its own message, never as proof or success', async () => {
    const message = 'Refusing to remove worktree with running agent sessions: request timed out'
    for (const refused of [
      null,
      { kind: 'other', observation: 'live' },
      { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation: 'exited' }
    ]) {
      const outcome = dispatchAgainstEmptyListing(async () => ({ refused, message }))
      await expect(outcome).rejects.toThrow(message)
      await expect(outcome).rejects.not.toBeInstanceOf(StructuredSessionTeardownRefusedError)
    }
    await expect(
      dispatchAgainstEmptyListing(async () => ({
        refused: { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation: 'live' },
        message: 42
      }))
    ).rejects.toThrow('The delete did not finish. Try again.')
  })
})
