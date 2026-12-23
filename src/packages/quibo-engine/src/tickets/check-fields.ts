import { EngineError, type Queryable, type TicketChanges, type TicketStatus } from '../contracts'
import { requireMultiLine, requireSingleLine, requireText } from './access'

const STATUSES: readonly TicketStatus[] = [
  'open',
  'waiting',
  'needs-approval',
  'needs-owner',
  'running',
  'stopping',
  'done',
  'cancelled'
]

export async function checkFields(db: Queryable, fields: TicketChanges): Promise<void> {
  if (fields.title !== undefined) {
    requireSingleLine(requireText(fields.title, 'title'), 'title')
  }
  if (fields.body !== undefined) {
    requireMultiLine(fields.body, 'body')
  }
  if (fields.status !== undefined && !STATUSES.includes(fields.status)) {
    throw new EngineError('invalid', 'Unknown status')
  }
  if (fields.priority !== undefined && !Number.isInteger(fields.priority)) {
    throw new EngineError('invalid', 'priority must be a whole number')
  }
  if (fields.projectId !== undefined) {
    const rows = await db.query('SELECT 1 FROM projects WHERE id = $1', [fields.projectId])
    if (rows.length === 0) {
      throw new EngineError('invalid', 'No such project')
    }
  }
  if (fields.workflowName != null) {
    const [workflow] = await db.query<{ disabled: boolean }>(
      'SELECT disabled FROM workflows WHERE name = $1',
      [fields.workflowName]
    )
    if (!workflow) {
      throw new EngineError('invalid', 'No such workflow')
    }
    if (workflow.disabled) {
      throw new EngineError('invalid', `Workflow ${fields.workflowName} is disabled`)
    }
  }
}
