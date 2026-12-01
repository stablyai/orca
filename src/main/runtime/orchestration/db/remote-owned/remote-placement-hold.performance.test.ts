import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { remotePlacementCreator } from './remote-placement-hold'

it('inherits paired retry routing without materializing the previous report', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    db.db.function('forbidden_report_read', () => {
      throw new Error('retry attribution read the report body')
    })
    db.db.exec(`
      INSERT INTO remote_dispatches (
        dispatch_id, conversation_id, task_id, run_id, environment_id,
        creator_handle, creator_turn_source, asker_proven
      ) VALUES ('attempt', 'conversation', 'task', 'run', 'server', 'creator', 'connector', 1);
      CREATE TEMP VIEW remote_dispatches AS
        SELECT proven.*, forbidden_report_read() AS last_report
        FROM (SELECT dispatch_id, conversation_id, task_id, creator_orca_session_id,
          creator_handle, creator_turn_source, asker_proven FROM main.remote_dispatches) proven;
    `)
    const result = remotePlacementCreator(
      db,
      { conversation_id: 'conversation' },
      {
        taskId: 'task',
        retryOf: 'attempt',
        creator: { kind: 'terminal', handle: 'creator' }
      }
    )
    expect(result.creatorTurnSource).toBe('connector-inherited')
  } finally {
    db.close()
  }
})
