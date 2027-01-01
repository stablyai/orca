export function getClientErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object' || !('code' in err)) {
    return undefined
  }
  return typeof err.code === 'string' ? err.code : undefined
}

export function isPaneRemintUnavailableError(err: unknown): boolean {
  const code = getClientErrorCode(err)
  const message = getClientErrorMessage(err)
  return (
    code === 'terminal_not_found' ||
    code === 'terminal_handle_stale' ||
    code === 'terminal_gone' ||
    message === 'terminal_not_found' ||
    message === 'terminal_handle_stale' ||
    message === 'terminal_gone'
  )
}

function getClientErrorMessage(err: unknown): string | undefined {
  if (!err || typeof err !== 'object' || !('message' in err)) {
    return undefined
  }
  return typeof err.message === 'string' ? err.message : undefined
}
