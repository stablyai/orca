import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { activitySessionKey, requestActivitySessionRoots } from './activity-session-roots'
import { activitySourceKeys } from './activity-source-keys'

const askRoot = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/native-chat/orchestration/structured-session-orca-session-id', () => ({
  resolveStructuredSessionOrcaSessionId: askRoot
}))

// Hidden sources are saved by these keys, so their text must not change between releases.
describe('activity source keys', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths read only the lists given.
  const state = {
    repos: [{ id: 'r1', projectGroupId: 'g1' }],
    projectGroups: [{ id: 'g1' }],
    folderWorkspaces: []
  } as unknown as AppState

  it('runs from group to session, and a folder workspace is its own project', () => {
    expect(
      activitySourceKeys(state, [], { worktreeId: 'r1::/work/feature', session: 'session:p' }).path
    ).toEqual(['group:g1', 'repo:r1', 'workspace:r1::/work/feature', 'session:p'])
    expect(activitySourceKeys(state, [], { worktreeId: 'folder:f1' }).path).toEqual(['folder:f1'])
  })

  it('names a terminal agent by its pane and a chat by its Orca session id', () => {
    const chat = '11111111-1111-4111-8111-111111111111'
    expect(activitySessionKey('tab-1:leaf-1')).toBe('session:tab-1:leaf-1')
    expect(activitySessionKey(chatPaneKey(chat))).toBe(`session:orca_session_id:${chat}`)
  })

  it('asks again after an answer naming the chat itself, so a later root still applies', async () => {
    vi.useFakeTimers()
    const chat = '22222222-2222-4222-8222-222222222222'
    const root = 'orca_session_id:33333333-3333-4333-8333-333333333333'
    askRoot.mockResolvedValueOnce(`orca_session_id:${chat}`).mockResolvedValue(root)
    requestActivitySessionRoots([{ sessionId: chat, hostId: 'local' }])
    await vi.runAllTimersAsync()
    expect(activitySessionKey(chatPaneKey(chat))).toBe(`session:${root}`)
    vi.useRealTimers()
  })
})
