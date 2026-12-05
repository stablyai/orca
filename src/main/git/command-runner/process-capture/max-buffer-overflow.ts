export function isMaxBufferOverflowError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }

  if (
    ('code' in error && error.code === 'ENOBUFS') ||
    ('outputTruncated' in error && error.outputTruncated === true)
  ) {
    return true
  }

  return (
    'message' in error && typeof error.message === 'string' && /\bmaxBuffer\b/i.test(error.message)
  )
}

export function describeMaxBufferOverflowError(error: unknown): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.length > 0) {
      return message
    }
  }
  return String(error)
}
