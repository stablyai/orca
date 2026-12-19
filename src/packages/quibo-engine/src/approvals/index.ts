import { notImplemented, type EngineContext, type ApprovalService } from '../contracts'

export function createApprovalService(_context: EngineContext): ApprovalService {
  return notImplemented<ApprovalService>('approvals')
}
