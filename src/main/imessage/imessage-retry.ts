export function isTransientReadError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if ('errcode' in error && typeof error.errcode === 'number') {
    const primary = error.errcode & 0xff
    return primary === 5 || primary === 6 || primary === 14 // BUSY, LOCKED, CANTOPEN
  }
  return 'code' in error && ['ENOENT', 'EBUSY', 'EAGAIN', 'EINTR'].includes(String(error.code))
}

// Only the dedicated worker waits. Retry after rollback, never around an outbound send.
export function retryRead<T>(read: () => T): T {
  const delays = [25, 75, 200]
  for (let attempt = 0; ; attempt++) {
    try {
      return read()
    } catch (error) {
      if (!isTransientReadError(error)) {
        throw error
      }
      if (attempt === delays.length) {
        throw new Error('IMESSAGE_BUSY')
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt])
    }
  }
}

export function readProblem(error: unknown) {
  if (error instanceof Error) {
    if ('code' in error && ['EPERM', 'EACCES'].includes(String(error.code))) {
      return 'permission'
    }
    if (error.message === 'IMESSAGE_DATABASE_CHANGED') {
      return 'database'
    }
    if (['IMESSAGE_CHAT_CHANGED', 'IMESSAGE_PARTICIPANTS_CHANGED'].includes(error.message)) {
      return 'chat'
    }
  }
  return undefined
}
