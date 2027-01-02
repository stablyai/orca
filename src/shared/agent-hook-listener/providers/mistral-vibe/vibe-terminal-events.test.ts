import { expect, it } from 'vitest'
import { createHookListenerState, admitLegacyAgentStatus } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { recordVibeHostLaunchToken } from './vibe-host-launch-tokens'

it('admits only a direct child in its root launch and store, and keeps the root resumable while the child finishes', () => {
  const state = createHookListenerState()
  const paneKey = 'tab-a:11111111-1111-4111-8111-111111111111'
  const root = 'e3632f7b-aa8a-4492-b79f-db479043aa36'
  const child = 'child-abcde12345abcde12345abcd'
  const send = (
    event: string,
    id: string,
    parent: string | null,
    fields: Record<string, unknown> = {},
    token = 'first-launch',
    store = '/a',
    replay = false
  ) => {
    const row = normalizeHookPayload(
      state,
      'mistral-vibe',
      {
        paneKey,
        env: 'test-env',
        launchToken: token,
        payload: {
          hook_event_name: event,
          session_id: id,
          parent_session_id: parent,
          cwd: '/project',
          transcript_path: `${store}/unified/${id}`,
          ...fields
        }
      },
      'test-env',
      { isReplay: replay }
    )
    if (row) {
      admitLegacyAgentStatus(state, 'main-status-update', row, {
        kind: 'current-producer',
        servingReadiness: { servingReady: true }
      })
    }
    return row
  }
  expect(send('pre_agent', child, root)).toBeNull()
  expect(send('session_start', root, null, { source: 'startup' }, '')).toBeNull()
  send('session_start', root, null, { source: 'startup' })
  const lead = send('pre_agent', root, null, { prompt: 'parent task', input_kind: 'user' })
  expect(lead?.providerSession).toEqual({
    key: 'session_id',
    id: root,
    transcriptPath: `/a/unified/${root}/CURRENT`,
    cwd: '/project'
  })
  expect(send('pre_agent', child, root, {}, 'old-launch')).toBeNull()
  expect(send('pre_agent', child, root, {}, 'first-launch', '/b')).toBeNull()
  expect(send('pre_agent', child, 'unrelated')).toBeNull()
  expect(send('pre_agent', child, root, {}, 'first-launch', '/a', true)).toBeNull()
  const active = send('pre_agent', child, root, { prompt: 'child task' })
  expect(active?.providerSession).toEqual(lead?.providerSession)
  expect(active?.payload.prompt).toBe('parent task')
  expect(active?.payload.subagents).toMatchObject([
    { id: child, state: 'working', description: 'child task' }
  ])
  expect(
    send('notification', root, null, { notification_type: 'turn_completed' })?.payload
  ).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })
  const ended = send('post_agent', child, root)
  expect(ended?.payload).toMatchObject({ state: 'done', subagents: [{ id: child, state: 'idle' }] })
  expect(ended?.providerSession).toEqual(lead?.providerSession)
  expect(send('post_agent', root, null)).toBeNull()
})

it('hands the pane only to the current launch and the turn its user opened', () => {
  const state = createHookListenerState()
  const paneKey = 'tab-a:22222222-2222-4222-8222-222222222222'
  const r1 = 'e3632f7b-aa8a-4492-b79f-db479043aa36'
  const r2 = '5b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d'
  const r3 = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'
  const send = (
    event: string,
    id: string,
    fields: Record<string, unknown> = {},
    token = 't1',
    replay = false
  ) => {
    const row = normalizeHookPayload(
      state,
      'mistral-vibe',
      {
        paneKey,
        env: 'test-env',
        launchToken: token,
        payload: {
          hook_event_name: event,
          session_id: id,
          parent_session_id: null,
          cwd: '/project',
          transcript_path: `/a/unified/${id}`,
          ...fields
        }
      },
      'test-env',
      { isReplay: replay }
    )
    if (row) {
      admitLegacyAgentStatus(state, 'main-status-update', row, {
        kind: 'current-producer',
        servingReadiness: { servingReady: true }
      })
    }
    return row
  }
  const user = (prompt: string) => ({ prompt, input_kind: 'user' })
  send('session_start', r1, { source: 'startup' })
  send('pre_agent', r1, user('one'))
  send('pre_tool', r1, { tool_name: 'bash' })
  expect(
    send('notification', r1, { notification_type: 'approval_requested', tool_name: 'bash' })
      ?.payload.state
  ).toBe('waiting')
  expect(send('pre_llm', r1)?.payload.state).toBe('working')
  expect(send('pre_llm', r1)).toBeNull()
  send('notification', r1, { notification_type: 'turn_completed' })

  expect(send('pre_tool', r2, {}, 't1')).toBeNull()
  expect(send('pre_agent', r2, user('replayed'), 't1', true)).toBeNull()
  const relaunch = send('pre_agent', r2, user('two'))
  expect(relaunch?.payload).toMatchObject({ state: 'working', prompt: 'two' })
  expect(relaunch?.providerSession?.id).toBe(r2)

  expect(send('pre_tool', r3, {}, 't2')).toBeNull()
  recordVibeHostLaunchToken(state, paneKey, 't2')
  expect(send('session_start', r3, { source: 'startup' }, 't2')?.providerSession?.id).toBe(r3)
  expect(send('notification', r2, { notification_type: 'turn_completed' }, 't1')).toBeNull()
  expect(send('session_start', r1, { source: 'startup' }, 't1')).toBeNull()
})

it('takes a late startup hook from another folder as the cwd, not as the end of an open turn', () => {
  const state = createHookListenerState()
  const paneKey = 'tab-a:33333333-3333-4333-8333-333333333333'
  const id = 'e3632f7b-aa8a-4492-b79f-db479043aa36'
  const send = (event: string, cwd: string, fields: Record<string, unknown> = {}) => {
    const row = normalizeHookPayload(
      state,
      'mistral-vibe',
      {
        paneKey,
        env: 'test-env',
        launchToken: 't1',
        payload: {
          hook_event_name: event,
          session_id: id,
          parent_session_id: null,
          cwd,
          transcript_path: `/a/unified/${id}`,
          ...fields
        }
      },
      'test-env',
      {}
    )
    if (row) {
      admitLegacyAgentStatus(state, 'main-status-update', row, {
        kind: 'current-producer',
        servingReadiness: { servingReady: true }
      })
    }
    return row
  }
  const shown = () => {
    const row = state.lastStatusByPaneKey.get(paneKey)
    return [row?.payload.state, row?.payload.prompt, row?.providerSession?.cwd]
  }
  send('session_start', '/old', { source: 'startup' })
  send('pre_agent', '/old', { prompt: 'one', input_kind: 'user' })
  send('notification', '/old', { notification_type: 'turn_completed' })
  send('session_start', '/new', { source: 'resume' })
  expect(shown()).toEqual(['done', 'one', '/new'])

  send('pre_agent', '/next', { prompt: 'two', input_kind: 'user' })
  send('pre_tool', '/next', { tool_name: 'bash' })
  send('notification', '/next', { notification_type: 'approval_requested', tool_name: 'bash' })
  send('session_start', '/next', { source: 'resume' })
  expect(shown()).toEqual(['waiting', 'two', '/next'])
  send('pre_llm', '/next')
  expect(shown()).toEqual(['working', 'two', '/next'])
})
