import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { findTabBookmarkRow } from '@/components/tab-bar/session-actions/tab-session-bookmark'
import { readAiVaultSessionBookmarkStatus } from '@/components/right-sidebar/ai-vault/scope/ai-vault-session-bookmarks'
import { toggleAiVaultSessionBookmark } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-bookmark-toggle'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { CmdJQuickActionContext } from './quick-action-context'
import { getTabBookmarkQuickAction } from './tab-bookmark-quick-action'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/components/tab-bar/session-actions/tab-session-bookmark', () => ({
  findTabBookmarkRow: vi.fn()
}))
vi.mock('@/components/right-sidebar/ai-vault/scope/ai-vault-session-bookmarks', () => ({
  readAiVaultSessionBookmarkStatus: vi.fn(() => 'ready'),
  refreshAiVaultSessionBookmarks: vi.fn(async () => {})
}))
vi.mock(
  '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-bookmark-toggle',
  () => ({
    toggleAiVaultSessionBookmark: vi.fn()
  })
)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the action reads only its target.
const ctx = {
  activeTabBookmarkTarget: { tab: { id: 'u1', worktreeId: 'wt' } }
} as unknown as CmdJQuickActionContext
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the toggle is mocked.
const row = { agent: 'omp', sessionId: 'provider-1' } as unknown as AiVaultSession

describe('Toggle Bookmark for This Chat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('toggles the tab’s History row and confirms an add', async () => {
    vi.mocked(findTabBookmarkRow).mockResolvedValueOnce(row)
    await getTabBookmarkQuickAction().run(ctx)
    expect(findTabBookmarkRow).toHaveBeenCalledWith(ctx.activeTabBookmarkTarget, {
      isCancelled: expect.any(Function),
      userRequested: true
    })
    expect(toggleAiVaultSessionBookmark).toHaveBeenCalledWith(row, { announceAdd: true })
  })

  it('says so when the chat has no saved conversation yet', async () => {
    vi.mocked(findTabBookmarkRow).mockResolvedValueOnce(null)
    await getTabBookmarkQuickAction().run(ctx)
    expect(toggleAiVaultSessionBookmark).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('writes nothing to a host too old to keep bookmarks', async () => {
    vi.mocked(findTabBookmarkRow).mockResolvedValueOnce(row)
    vi.mocked(readAiVaultSessionBookmarkStatus).mockReturnValueOnce('unavailable')
    await getTabBookmarkQuickAction().run(ctx)
    expect(toggleAiVaultSessionBookmark).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('is offered only with a chat or agent terminal in front', () => {
    const action = getTabBookmarkQuickAction()
    expect(action.isAvailable(ctx)).toEqual({ available: true })
    expect(action.isAvailable({ ...ctx, activeTabBookmarkTarget: null }).available).toBe(false)
  })
})
