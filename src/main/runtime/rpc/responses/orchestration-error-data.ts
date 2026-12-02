import { OrchestrationError } from '../../orchestration/orchestration-error'

/** An orchestration refusal keeps its own data, effectsApplied above all, whatever code it maps to. */
export function orchestrationErrorData(error: unknown): object | undefined {
  return error instanceof OrchestrationError &&
    typeof error.data === 'object' &&
    error.data !== null &&
    !Array.isArray(error.data)
    ? error.data
    : undefined
}
