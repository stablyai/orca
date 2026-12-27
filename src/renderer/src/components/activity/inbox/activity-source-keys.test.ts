import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { activitySessionKey } from './activity-session-roots'
import { activitySourceKeys } from './activity-source-keys'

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
})
