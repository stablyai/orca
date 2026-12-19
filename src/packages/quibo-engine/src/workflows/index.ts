import { notImplemented, type EngineContext, type WorkflowService } from '../contracts'

export function createWorkflowService(_context: EngineContext): WorkflowService {
  return notImplemented<WorkflowService>('workflows')
}
