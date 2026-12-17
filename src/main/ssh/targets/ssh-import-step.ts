import type { SshImportRequester } from '../application/ssh-application-requests'

// Release profile ordering even if an existing file or ssh -G operation takes longer to settle.
export async function runSshImportStep<T>(
  requester: SshImportRequester | undefined,
  run: () => Promise<T>
): Promise<T> {
  if (!requester) {
    return run()
  }
  const { signal, isCurrent } = requester
  if (signal.aborted || !isCurrent()) {
    throw new Error('SSH import cancelled')
  }
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(new Error('SSH import cancelled'))
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([run(), cancelled.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
