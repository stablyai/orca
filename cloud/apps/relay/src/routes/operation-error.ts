export function operationError(error: unknown): string {
  return error instanceof Error ? error.message : 'operation_failed'
}
