import type { StructuredSessionOpenResult } from '../../../../../shared/agent-session/view/open-structured-agent-session'

export function reportStructuredOpen(
  result: StructuredSessionOpenResult,
  onOpened?: (value: Extract<StructuredSessionOpenResult, { kind: 'opened' }>) => void
): boolean {
  if (result.kind !== 'opened') {
    return false
  }
  onOpened?.(result)
  return true
}
