import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_VAULT_BOOKMARK_NOTES_UPDATE_REQUIRED } from '../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import {
  AI_VAULT_BOOKMARK_NOTES_RUNTIME_CAPABILITY,
  AI_VAULT_BOOKMARKS_RUNTIME_CAPABILITY
} from '../../../../../shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import { callRuntimeResult, getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createWebAiVaultBookmarksApi } from './web-ai-vault-bookmarks-api'

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: vi.fn(),
  getRemoteRuntimeStatus: vi.fn()
}))
vi.mock('../../runtime/client/web-runtime-session', () => ({
  requireActiveEnvironment: () => ({ id: 'env' }),
  assertActiveEnvironment: () => {}
}))

function hostWith(...capabilities: string[]): void {
  const status: RuntimeStatus = {
    runtimeId: 'runtime',
    rendererGraphEpoch: 0,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    capabilities
  }
  vi.mocked(getRemoteRuntimeStatus).mockResolvedValue(status)
}

const ref = { agent: 'claude', sessionId: 'abc' }

beforeEach(() => {
  vi.mocked(callRuntimeResult).mockReset().mockResolvedValue({ bookmarks: [] })
})

describe('web bookmark notes', () => {
  it('sends nothing with a note to a host that keeps bookmarks but not notes', async () => {
    hostWith(AI_VAULT_BOOKMARKS_RUNTIME_CAPABILITY)
    const api = createWebAiVaultBookmarksApi()
    await expect(
      api.mutateAiVaultBookmarks?.({ kind: 'note', ...ref, note: 'why' })
    ).rejects.toThrow(AI_VAULT_BOOKMARK_NOTES_UPDATE_REQUIRED)
    await expect(
      api.mutateAiVaultBookmarks?.({ kind: 'add', bookmark: { ...ref, cwd: null, note: 'why' } })
    ).rejects.toThrow(AI_VAULT_BOOKMARK_NOTES_UPDATE_REQUIRED)
    expect(callRuntimeResult).not.toHaveBeenCalled()
  })

  it('still bookmarks on that host when no note is involved', async () => {
    hostWith(AI_VAULT_BOOKMARKS_RUNTIME_CAPABILITY)
    const api = createWebAiVaultBookmarksApi()
    await api.mutateAiVaultBookmarks?.({ kind: 'add', bookmark: { ...ref, cwd: null } })
    expect(callRuntimeResult).toHaveBeenCalledTimes(1)
  })

  it('sends notes to a host that keeps them', async () => {
    hostWith(AI_VAULT_BOOKMARKS_RUNTIME_CAPABILITY, AI_VAULT_BOOKMARK_NOTES_RUNTIME_CAPABILITY)
    const api = createWebAiVaultBookmarksApi()
    await api.mutateAiVaultBookmarks?.({ kind: 'note', ...ref, note: 'why' })
    expect(callRuntimeResult).toHaveBeenCalledWith(
      'ui.mutateAiVaultBookmarks',
      { kind: 'note', ...ref, note: 'why' },
      15_000
    )
  })
})
