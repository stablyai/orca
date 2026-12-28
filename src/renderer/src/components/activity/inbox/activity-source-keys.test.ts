import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import {
  activitySessionKey,
  currentActivitySourceKeys,
  requestActivitySessionRoots
} from './activity-session-roots'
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

  it('keeps copies under one id on two hosts apart', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths read only the lists given.
    const twins = {
      repos: [
        { id: 'r1', projectGroupId: 'g1' },
        { id: 'r1', executionHostId: 'runtime:s1' }
      ],
      projectGroups: [{ id: 'g1' }],
      folderWorkspaces: [{ id: 'f1' }, { id: 'f1', executionHostId: 'runtime:s1' }]
    } as unknown as AppState
    const pathOn = (worktreeId: string, hostId: 'local' | 'runtime:s1'): string[] =>
      activitySourceKeys(twins, [], { worktreeId, hostId }).path
    expect(pathOn('r1::/w', 'local')).toEqual(['group:g1', 'repo:r1', 'workspace:r1::/w'])
    expect(pathOn('r1::/w', 'runtime:s1')).toEqual([
      'repo:runtime:s1\0r1',
      'workspace:runtime:s1\0r1::/w'
    ])
    const serverSsh = { worktreeId: 'r1::/w', hostId: 'ssh:x', runtimeOwnerEnvironmentId: 's1' }
    expect(activitySourceKeys(twins, [], { ...serverSsh, hostId: 'ssh:x' }).path).toEqual(
      pathOn('r1::/w', 'runtime:s1')
    )
    expect(pathOn('folder:f1', 'local')).toEqual(['folder:f1'])
    expect(pathOn('folder:f1', 'runtime:s1')).toEqual(['folder:runtime:s1\0f1'])
  })

  it('names a terminal agent by its pane and a chat by its Orca session id', () => {
    const chat = '11111111-1111-4111-8111-111111111111'
    const leaf = '44444444-4444-4444-8444-444444444444'
    expect(activitySessionKey(`tab-1:${leaf}`)).toBe(`session:${leaf}`)
    expect(activitySessionKey(`tab-2:${leaf}`)).toBe(`session:${leaf}`)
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
    expect(currentActivitySourceKeys([`session:orca_session_id:${chat}`, 'repo:r1'])).toEqual([
      `session:${root}`,
      'repo:r1'
    ])
    vi.useRealTimers()
  })
})
