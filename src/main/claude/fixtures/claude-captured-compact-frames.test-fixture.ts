// CLI 2.1.283 / SDK 0.3.251 capture: sanitized session/text; original frame order, UUIDs and relative times.

type CapturedCompactEvent =
  | { at: number; sent: { text: string; uuid: string } }
  | { at: number; interrupt: true }
  | { at: number; frame: Record<string, unknown> }

export const CAPTURED_COMPACT_SESSION_ID = '00000000-0000-4000-8000-000000000001'

const lifecycle = (commandUuid: string, state: string) => ({
  type: 'command_lifecycle',
  command_uuid: commandUuid,
  state
})

export const CAPTURED_COMPACT_SUCCEEDS: CapturedCompactEvent[] = [
  { at: 1750, sent: { text: '/compact', uuid: '563c9bb2-241a-4946-a35b-0f9088fd05de' } },
  { at: 1751, frame: lifecycle('968b34fc-76cc-41bc-adfc-34f8840637a0', 'completed') },
  { at: 1753, frame: lifecycle('563c9bb2-241a-4946-a35b-0f9088fd05de', 'queued') },
  { at: 1753, frame: lifecycle('563c9bb2-241a-4946-a35b-0f9088fd05de', 'started') },
  {
    at: 1757,
    frame: {
      type: 'system',
      subtype: 'status',
      status: 'compacting',
      uuid: 'de45cbf4-0f29-4ad7-a2a4-f9d9d8847f88'
    }
  },
  {
    at: 6602,
    frame: {
      type: 'system',
      subtype: 'status',
      status: null,
      compact_result: 'success',
      uuid: 'c9cd62b1-02d9-48fc-bb07-1ccb4889c0af'
    }
  },
  {
    at: 6608,
    frame: {
      type: 'system',
      subtype: 'init',
      uuid: '9cebf016-94d0-43d5-a23b-acbd606efeae',
      model: 'claude-opus-5-5[1m]'
    }
  },
  {
    at: 6609,
    frame: {
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: {
        trigger: 'manual',
        pre_tokens: 13576,
        post_tokens: 1011,
        cumulative_dropped_tokens: 12565,
        duration_ms: 4711
      },
      uuid: '1ed30bd1-8113-4c3d-b4ef-8020a2f80bfe'
    }
  },
  {
    at: 6609,
    frame: {
      type: 'user',
      parent_tool_use_id: null,
      isReplay: false,
      isSynthetic: true,
      uuid: '4fa68de9-8e28-40d1-a332-da8dba6edd14',
      message: {
        role: 'user',
        content:
          'This session is being continued from a previous conversation that ran out of context. [summary scrubbed]'
      }
    }
  },
  {
    at: 6609,
    frame: {
      type: 'user',
      parent_tool_use_id: null,
      isReplay: true,
      uuid: '302b225c-05fd-45a5-ac2d-0435f9b50845',
      message: { role: 'user', content: '<local-command-stdout>Compacted</local-command-stdout>' }
    }
  },
  {
    at: 6609,
    frame: {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '',
      user_message_uuid: '563c9bb2-241a-4946-a35b-0f9088fd05de',
      uuid: 'd4c86a55-621b-40ae-9f26-612c842d3ca2'
    }
  }
]
