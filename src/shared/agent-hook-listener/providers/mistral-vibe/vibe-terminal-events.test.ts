import { expect, it } from 'vitest'
import { createHookListenerState, admitLegacyAgentStatus } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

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
