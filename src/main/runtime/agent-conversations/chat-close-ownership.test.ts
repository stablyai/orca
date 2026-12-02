import { expect, it } from 'vitest'
import { chatCloseOwnership } from './chat-close-ownership'

const root = 'orca_session_id:6970f8ab-6dc4-4715-99d1-39300c993f0f'
const record = { sessionId: root, location: { workspaceId: 'workspace-1' } }

function ownership(resource: Record<string, string>) {
  const db = {
    getWorkerTerminalResourceByProcessIncarnation: () => ({
      worktree_id: 'workspace-1',
      owner_dispatch_id: 'dispatch-1',
      origin_dispatch_id: 'dispatch-1',
      ...resource
    }),
    getDispatchContextById: () => ({ assignee_orca_session_id: root, status: 'completed' })
  }
  const args: unknown[] = [{ getLoadedOrchestrationDb: () => db }, {}, root, record, null]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubs carry only the fields chatCloseOwnership reads for a worker with a recorded resource.
  return chatCloseOwnership(...(args as Parameters<typeof chatCloseOwnership>))
}

it('retires a worker chat only after its terminal is released and not kept open', () => {
  const owned = { ownership_state: 'owned', release_state: 'not_requested', retained_reason: '' }
  expect(ownership(owned)).toBe('kept_open')
  expect(
    ownership({ ...owned, release_state: 'retained', retained_reason: 'user_requested' })
  ).toBe('kept_open')
  expect(ownership({ ...owned, release_state: 'retained', retained_reason: 'user_kept' })).toBe(
    'kept_open'
  )
  expect(ownership({ ...owned, ownership_state: 'released', release_state: 'released' })).toBe(
    'worker'
  )
})
