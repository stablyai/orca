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

it.each([
  ['owned', 'not_requested', '', 'kept_open'],
  ['owned', 'retained', 'user_requested', 'kept_open'],
  ['owned', 'retained', 'user_kept', 'kept_open'],
  ['released', 'released', '', 'worker']
])(
  'classifies a %s worker in release state %s (%s) as %s',
  (ownership_state, release_state, retained_reason, expected) => {
    expect(ownership({ ownership_state, release_state, retained_reason })).toBe(expected)
  }
)
