import { notImplemented, type EngineContext, type BudgetService } from '../contracts'

export function createBudgetService(_context: EngineContext): BudgetService {
  return notImplemented<BudgetService>('budget')
}
