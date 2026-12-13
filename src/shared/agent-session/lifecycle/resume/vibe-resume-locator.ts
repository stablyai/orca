export function isVibeRootSessionId(id: string): boolean {
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)
}

export function isVibeSessionDirectory(path: unknown, id: string): path is string {
  return (
    typeof path === 'string' &&
    path.startsWith('/') &&
    !path.startsWith('//') &&
    path.endsWith(`/unified/${id}`) &&
    !/\p{Cc}/u.test(path) &&
    !path.split('/').some((part) => part === '.' || part === '..')
  )
}

export function readVibeTerminalSession(payload: Record<string, unknown>) {
  const { session_id: id, transcript_path: directory } = payload
  if (
    typeof id !== 'string' ||
    !isVibeRootSessionId(id) ||
    !isVibeSessionDirectory(directory, id)
  ) {
    return null
  }
  return { key: 'session_id' as const, id, transcriptPath: `${directory}/CURRENT` }
}
