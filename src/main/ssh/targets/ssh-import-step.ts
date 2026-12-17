import type { SshImportRequester } from '../application/ssh-application-requests'

export function checkSshRequester(requester?: SshImportRequester): void {
  if (requester && (requester.signal.aborted || !requester.isCurrent())) {
    throw new Error('SSH import cancelled')
  }
}

// A file read may take longer to settle than its requesting document lives.
export async function runSshImportStep<T>(
  requester: SshImportRequester | undefined,
  run: () => Promise<T>
): Promise<T> {
  if (!requester) {
    return run()
  }
  checkSshRequester(requester)
  const { signal } = requester
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(new Error('SSH import cancelled'))
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([run(), cancelled.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
